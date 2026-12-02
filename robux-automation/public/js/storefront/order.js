// Placing an order and following it to delivery: the payment panel (Bonum
// checkout — the only way to pay) and the status poll that drives the stepper.
//
// The status vocabulary this reads from lives in order-status-view.js, which
// the history list shares — see the note at the top of that file.

import { $, showResult, setLoading, setHidden } from '../common/dom.js';
import { request, jsonBody } from '../common/api.js';
import { formatMnt, formatNumber } from '../common/format.js';
import { state } from './state.js';
import { orderBlockedReason, loadExperienceReadiness, loadFulfillmentRoute } from './fulfilment.js';
import { loadProfile, renderLevel } from './profile.js';
import { statusView } from './order-status-view.js';
import { selectTab } from './tabs.js';
import { reserveMessengerTab, renderMessengerHandoff, messengerLink, messengerText } from './messenger.js';
import { setOnlinePayVisible, initOnlinePayButton } from './online-pay.js';
import { initGroupInvite, isGroupJoinRequired, openGroupJoinDialog } from './group-invite.js';
import { initContactAdmin, renderContactAdmin } from './contact-admin.js';

// Payment is offered for exactly the statuses the server's
// /orders/:id/bonum-invoice accepts. Not while a payment is already being
// processed (or an older bank receipt is in review): that would be paying
// twice.
const CAN_PAY_ONLINE = ['awaiting_payment', 'payment_rejected'];

// Set by main.js once orders.js is initialised. A plain import would be a
// cycle — orders.js already imports resumeOrder from here — and this module
// must keep working if the history panel is not on the page at all.
let refreshHistory = () => {};

export function onOrderChanged(callback) {
  refreshHistory = callback;
}

export function stopPaymentPolling() {
  if (state.paymentPollTimer) clearTimeout(state.paymentPollTimer);
  state.paymentPollTimer = null;
}

function setStepper(stepNumber) {
  document.querySelectorAll('.stepper-item').forEach((item) => {
    const step = Number(item.dataset.step);
    item.classList.toggle('is-done', step < stepNumber);
    item.classList.toggle('is-active', step === stepNumber);
    item.querySelector('.stepper-dot').textContent = step < stepNumber ? '✓' : String(step);
  });
}

// Event and referral bonuses are separate promises, so both are named rather
// than merged into one opaque "+15%".
function renderBonusNote(data) {
  const parts = [];
  if (data.bonusPercent > 0) {
    parts.push(`${data.eventName || 'Эвент'} +${data.bonusPercent}%`);
  }
  if (data.referralBonusPercent > 0) {
    parts.push(data.referralCode
      ? `Урилга (${data.referralCode}) +${data.referralBonusPercent}%`
      : `Урилга +${data.referralBonusPercent}%`);
  }

  $('bonus-note').hidden = !parts.length;
  if (!parts.length) return;
  $('bonus-note').textContent = `🎉 ${parts.join(' · ')} · ${formatNumber(data.deliveredRobux)} Robux хүргэгдэнэ`;
}

function showPaymentPanel(data) {
  $('create-form').hidden = true;
  state.orderId = data.orderId;
  $('payment-reference').textContent = data.paymentReference;
  $('payment-amount').textContent = formatMnt(data.amountMnt);

  const view = statusView(data.status || 'awaiting_payment');
  $('payment-status').className = `badge ${view.badge}`;
  $('payment-status').textContent = view.label;

  renderBonusNote(data);
  renderMessengerHandoff({
    deliveryMethod: data.deliveryMethod,
    messengerUrl: data.messengerUrl,
    reference: data.paymentReference,
    robux: data.deliveredRobux || data.requestedRobux,
    amountMnt: data.amountMnt
  });

  setStepper(view.step);
  // A resumed order may already be paid.
  setOnlinePayVisible('', CAN_PAY_ONLINE.includes(data.status || 'awaiting_payment'));
  $('payment-result').hidden = true;
  $('payment-panel').hidden = false;
  $('payment-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  renderContactAdmin({
    deliveryMethod: data.deliveryMethod,
    status: data.status || 'awaiting_payment',
    reference: data.paymentReference
  });
  pollPaymentStatus(data.orderId, data.status || 'awaiting_payment');
}

/**
 * Reopens an order the buyer left unfinished, straight into the panel it was
 * abandoned from.
 *
 * @param {object} row a game_passes row as /profile returns it
 */
export async function resumeOrder(row) {
  selectTab('buy');
  try {
    showPaymentPanel({
      orderId: row.id,
      paymentReference: row.payment_reference,
      deliveryMethod: row.delivery_method,
      amountMnt: row.amount_mnt,
      status: row.status,
      bonusPercent: row.bonus_percent,
      referralBonusPercent: row.referral_bonus_percent,
      deliveredRobux: row.delivered_robux || row.price,
      requestedRobux: row.price
    });
  } catch (error) {
    showResult($('create-result'), error.message, true);
  }
}

async function pollPaymentStatus(orderId, lastStatus) {
  stopPaymentPolling();
  try {
    const data = await request('/profile');
    const order = data.gamePasses.find((gamePass) => gamePass.id === orderId);
    const status = order?.status || lastStatus;
    const view = statusView(status);
    if (order) {
      renderContactAdmin({
        deliveryMethod: order.delivery_method,
        status,
        reference: order.payment_reference
      });
    }

    if (status !== lastStatus) {
      $('payment-status').className = `badge ${view.badge}`;
      $('payment-status').textContent = view.label;
      setStepper(view.step);
      setOnlinePayVisible('', CAN_PAY_ONLINE.includes(status));
      // The history list is showing this same order; it must not still be
      // claiming the old status while the panel above it shows the new one.
      refreshHistory();

      if (status === 'payment_rejected') {
        // A rejection isn't the end — the buyer can pay again against the
        // same order, so the pay button stays.
        showResult(
          $('payment-result'),
          order?.rejection_reason
            ? `Төлбөр татгалзсан: ${order.rejection_reason}. Дахин төлнө үү.`
            : 'Төлбөр татгалзсан. Дахин төлнө үү.',
          true
        );
      } else if (view.note) {
        showResult($('payment-result'), view.note, status === 'failed');
      }
    }

    if (view.terminal) {
      // The level ring can only have moved on a completed order, and the
      // response already in hand carries it — no second round trip.
      if (status === 'completed' && data.level) renderLevel(data.level);
      return;
    }

    state.paymentPollTimer = setTimeout(() => pollPaymentStatus(orderId, status), 4000);
  } catch {
    state.paymentPollTimer = setTimeout(() => pollPaymentStatus(orderId, lastStatus), 5000);
  }
}

// Puts the panel back to its pre-order state. Called on logout, and by the
// "place another order" button once one has finished.
export function resetOrderPanel() {
  stopPaymentPolling();
  state.orderId = null;
  $('create-form').hidden = false;
  $('payment-panel').hidden = true;
  $('create-result').hidden = true;
  setHidden('contact-admin', true);
}

export function initOrder() {
  // «Төлөх» checks group membership on the server first; a buyer who is not
  // in the group is asked to join before the payment page opens.
  initOnlinePayButton(
    '',
    () => (state.orderId ? `/orders/${state.orderId}/bonum-invoice` : null),
    (error, retry) => {
      if (!isGroupJoinRequired(error)) return false;
      openGroupJoinDialog(error.data.groupUrl, retry);
      return true;
    }
  );
  initGroupInvite();
  initContactAdmin();

  // Leaves the finished order alone in the history and gives the buyer the
  // form back. Without it the only way to place a second order was a reload.
  $('new-order-btn')?.addEventListener('click', () => {
    resetOrderPanel();
    $('create-form').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  $('create-order-btn').addEventListener('click', async () => {
    const button = $('create-order-btn');

    // The button was left enabled precisely so it can explain itself here.
    const blocked = orderBlockedReason();
    if (blocked) {
      showResult($('create-result'), blocked, true);
      return;
    }

    if (!state.selectedOrderPackageId) {
      showResult($('create-result'), 'Robux багц сонгоно уу.', true);
      return;
    }

    let url;
    const body = { packageId: state.selectedOrderPackageId };
    // Only the legacy manual route hands off to Messenger. Taken before the
    // request, while this click still counts as a gesture — see
    // reserveMessengerTab.
    const messengerTab = state.method === 'manual' ? reserveMessengerTab() : null;
    if (state.method === 'group') {
      url = '/create-group-order';
    } else if (state.method === 'robux_send') {
      url = '/create-robux-send-order';
    } else if (state.method === 'manual') {
      url = '/create-manual-order';
    } else {
      // Name and description are the server's to generate. universeId is only
      // sent when the buyer actually had a choice to make.
      url = '/create-gamepass';
      if (state.authorizedUniverseIds.length > 1) body.universeId = $('gamepass-universe').value;
    }

    setLoading(button, true, 'Үүсгэж байна…');
    try {
      const data = await request(
        url,
        jsonBody('POST', body),
        'Захиалга үүсгэж чадсангүй. Мэдээллээ шалгана уу.'
      );
      // The code goes to Messenger right away, before the buyer has to find
      // the button. An order that turned out not to be manual (an older one
      // of theirs still in flight) gives the tab back.
      const order = {
        reference: data.paymentReference,
        robux: data.deliveredRobux || data.requestedRobux,
        amountMnt: data.amountMnt
      };
      const link = data.deliveryMethod === 'manual' ? messengerLink(data.messengerUrl, order) : null;
      if (messengerTab) {
        if (link) messengerTab.go(link, messengerText(order));
        else messengerTab.cancel();
      }
      showPaymentPanel(data);
      loadProfile();
      refreshHistory();
    } catch (error) {
      messengerTab?.cancel();
      showResult($('create-result'), error.message, true);
      // Most likely the experience changed on Roblox since we last looked;
      // redraw the checklist from what Roblox says now.
      if (state.method === 'gamepass') loadExperienceReadiness();
      // Limits or friendship may have changed since the page loaded.
      if (state.method === 'robux_send') loadFulfillmentRoute();
    } finally {
      setLoading(button, false);
    }
  });
}

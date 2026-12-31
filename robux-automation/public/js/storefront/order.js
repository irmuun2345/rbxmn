// Placing an order and following it to delivery: the payment panel (Bonum
// checkout — the only way to pay) and the status poll that drives the stepper.
//
// The status vocabulary this reads from lives in order-status-view.js, which
// the history list shares — see the note at the top of that file.

import { $, showResult, setLoading, setHidden } from '../common/dom.js';
import { confirmTopup, rememberCheckout } from './confirm-topup.js';
import { request, jsonBody } from '../common/api.js';
import { formatMnt, formatNumber } from '../common/format.js';
import { state } from './state.js';
import { orderBlockedReason, gameGuideNeeded, openGameGuide, useCheckedGame, loadExperienceReadiness, loadFulfillmentRoute } from './fulfilment.js';
import { loadProfile, renderLevel } from './profile.js';
import { statusView, isSending, QUICK_CHECKS, SENDING_TEXT } from './order-status-view.js';
import { selectTab } from './tabs.js';
import { setOnlinePayVisible, initOnlinePayButton } from './online-pay.js';
import { initContactAdmin, renderContactAdmin } from './contact-admin.js';

// Payment is offered for exactly the statuses the server's
// /orders/:id/checkout accepts. Not while a payment is already being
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

// Looks left before the panel stops acting as if the Robux land any second.
let quickChecks = 0;

const TITLES = { pay: 'Төлбөрөө төлнө үү', track: 'Захиалгын явц', done: 'Захиалга дууслаа' };

// Everything the panel shows about where an order is: badge, track, and the
// moving parts while a paid order is on its way.
function renderStatus(status, view, method, { fresh = false } = {}) {
  const live = isSending(status, method) && quickChecks > 0;
  const paid = ['payment_approved', 'fulfillment_pending', 'fulfillment_processing'].includes(status);
  $('payment-status').className = `badge ${view.badge}`;
  $('payment-status').textContent = live ? SENDING_TEXT.label : view.label;
  $('payment-title').textContent = status === 'completed' ? TITLES.done
    : CAN_PAY_ONLINE.includes(status) || status === 'requested' ? TITLES.pay : TITLES.track;
  $('payment-amount-label').textContent = paid || status === 'completed' ? 'Төлсөн дүн' : 'Төлөх дүн';
  $('order-live').hidden = !live;
  if (live) {
    $('order-live-label').textContent = SENDING_TEXT.label;
    $('order-live-note').textContent = SENDING_TEXT.note;
  }
  // statusView: 2 awaiting payment, 3 checking it, 4 delivering, 5 done.
  setStepper(view.step <= 3 ? 2 : view.step - 1 + (view.step === 5 ? 1 : 0));
  $('order-stepper').classList.toggle('is-moving', live || paid);
  $('order-stepper').classList.toggle('is-fresh', fresh && status === 'completed');
  return live;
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
  state.paymentReview = {
    username: state.username, recipientId: state.recipientId, method: data.deliveryMethod || state.method || 'gamepass',
    productName: data.productName, robux: data.deliveredRobux || data.requestedRobux, amountMnt: data.amountMnt
  };
  $('payment-reference').textContent = data.paymentReference;
  $('payment-amount').textContent = formatMnt(data.amountMnt);

  const status = data.status || 'awaiting_payment';
  quickChecks = QUICK_CHECKS;
  renderStatus(status, statusView(status, data.deliveryMethod), data.deliveryMethod);

  renderBonusNote(data);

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
      productName: row.delivery_method === 'fruit' ? row.name : undefined,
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
    const view = statusView(status, order?.delivery_method, order?.completed_at, order?.refund_requested_at);
    if (order) {
      renderContactAdmin({
        deliveryMethod: order.delivery_method,
        status,
        reference: order.payment_reference
      });
    }

    if (status !== lastStatus) {
      quickChecks = QUICK_CHECKS;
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

    // The live box says this already, and says it better.
    const live = renderStatus(status, view, order?.delivery_method, { fresh: status !== lastStatus });
    if (live) $('payment-result').hidden = true;
    quickChecks -= 1;

    if (view.terminal) {
      // The level ring can only have moved on a completed order, and the
      // response already in hand carries it — no second round trip.
      if (status === 'completed' && data.level) renderLevel(data.level);
      return;
    }

    state.paymentPollTimer = setTimeout(() => pollPaymentStatus(orderId, status), live ? 2000 : 4000);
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
  initOnlinePayButton(
    '',
    () => (state.orderId ? `/orders/${state.orderId}/checkout` : null),
    async () => {
      const review = state.paymentReview;
      const orderId = state.orderId;
      if (!review?.recipientId) throw new Error('Аккаунтаа шалгахын тулд хуудсаа шинэчилнэ үү.');
      const hasPurchase = state.methods?.group?.hasPurchase;
      const firstTopup = typeof hasPurchase === 'boolean' ? !hasPurchase : undefined;
      if (!await confirmTopup({ ...review, firstTopup }) || orderId !== state.orderId) return null;
      rememberCheckout(orderId);
      return jsonBody('POST', { recipientId: review.recipientId, confirmed: true });
    }
  );
  initContactAdmin();

  // Leaves the finished order alone in the history and gives the buyer the
  // form back. Without it the only way to place a second order was a reload.
  $('new-order-btn')?.addEventListener('click', () => {
    resetOrderPanel();
    $('create-form').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  $('gamepass-ask-admin').addEventListener('click', () => {
    if (!state.selectedOrderPackageId && !state.customRobux) {
      showResult($('create-result'), 'Эхлээд хүссэн хэмжээгээ оруулах эсвэл багц сонгоно уу.', true);
      $('account-quantity').focus();
      return;
    }
    openGameGuide({ admin: true, payAdmin });
  });

  $('create-order-btn').addEventListener('click', async () => {
    const button = $('create-order-btn');

    // The button was left enabled precisely so it can explain itself here.
    if (!state.selectedOrderPackageId && !state.customRobux) {
      showResult($('create-result'), 'Хүссэн хэмжээгээ оруулах эсвэл багц сонгоно уу.', true);
      return;
    }
    const guide = gameGuideNeeded();
    if (guide) {
      openGameGuide({ ...guide, payAdmin, proceed: orderOnCheckedGame });
      return;
    }
    const blocked = orderBlockedReason();
    if (blocked) {
      showResult($('create-result'), blocked, true);
      return;
    }

    setLoading(button, true, state.method === 'gamepass' ? 'Game Pass бэлдэж, шалгаж байна…' : 'Үүсгэж байна…');
    try {
      await placeOrder(state.method);
    } catch (error) {
      // No pass, or one the bot cannot see: offer to pay and leave it to an admin.
      if (['bot_cannot_see', 'pass_failed'].includes(error.data?.reason)) openGameGuide({ reason: error.message, payAdmin });
      else showResult($('create-result'), error.message, true);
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

const CREATE_URL = { group: '/create-group-order', robux_send: '/create-robux-send-order', manual: '/create-manual-order' };

async function placeOrder(method) {
  const pkg = state.packages.find(p=>p.id===state.selectedOrderPackageId);
  const quantity = state.customRobux || (pkg?.tiered && pkg.robuxAmount);
  const body = {
    ...(quantity ? {robuxAmount:quantity} : {packageId:state.selectedOrderPackageId}),
    recipientId:state.recipientId
  };
  // universeId is only sent when the buyer actually had a choice to make.
  if (!CREATE_URL[method] && state.authorizedUniverseIds.length > 1) body.universeId = $('gamepass-universe').value;
  const data = await request(
    CREATE_URL[method] || '/create-gamepass',
    jsonBody('POST', body),
    'Захиалга үүсгэж чадсангүй. Мэдээллээ шалгана уу.'
  );
  showPaymentPanel(data);
  loadProfile();
  refreshHistory();
}

const payAdmin = () => placeOrder('manual');

// The guide found everything in place, so the order they wanted goes ahead.
async function orderOnCheckedGame(universeId) {
  await useCheckedGame(universeId);
  $('create-order-btn').click();
}

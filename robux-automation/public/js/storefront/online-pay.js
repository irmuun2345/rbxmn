// The server selects the hosted gateway and verifies payment separately.
import { $, showResult, setLoading } from '../common/dom.js';
import { request } from '../common/api.js';

// One lookup per page load: whether the server can take payment at all, and
// where buyers contact us (our Facebook page).
let methodsPromise = null;

function paymentInfo() {
  if (!methodsPromise) {
    methodsPromise = request('/payments/methods')
      .then((data) => ({ available: Boolean(data.available ?? data.bonum), contactUrl: data.contactUrl || null }))
      .catch(() => ({ available: false, contactUrl: null }));
  }
  return methodsPromise;
}

export function onlinePaymentAvailable() {
  return paymentInfo().then((info) => info.available);
}

export function contactUrl() {
  return paymentInfo().then((info) => info.contactUrl);
}

/**
 * Shows the pay button while payment is owed — or, if checkout is not switched
 * on, a note saying payment is unavailable, so the buyer is never left with
 * nothing to press and no idea why.
 */
export async function setOnlinePayVisible(prefix, owed) {
  const box = $(`${prefix}online-pay`);
  const unavailable = $(`${prefix}online-pay-unavailable`);
  if (!box) return;
  const available = await onlinePaymentAvailable();
  box.hidden = !(owed && available);
  if (unavailable) unavailable.hidden = !(owed && !available);
  if (box.hidden) $(`${prefix}online-pay-result`).hidden = true;
}

function isSafeCheckoutLink(link) {
  const value = String(link || '');
  return /^https:\/\//i.test(value);
}

// Asks the server for the checkout link and goes there. Throws on refusal.
export async function openCheckout(url, options = { method: 'POST' }) {
  const data = await request(url, options, 'Төлбөрийн хуудас нээж чадсангүй.');
  if (!isSafeCheckoutLink(data.followUpLink)) {
    throw new Error('Төлбөрийн хуудас нээж чадсангүй.');
  }
  // Same tab: the gateway sends the buyer back when they finish, where the
  // order's status will already reflect the webhook.
  window.location.assign(data.followUpLink);
}

/**
 * Wires a "pay" button. `invoiceUrl()` returns the endpoint for the current
 * order/gift card, or null when there is none.
 */
export function initOnlinePayButton(prefix, invoiceUrl, review = null) {
  const button = $(`${prefix}online-pay-btn`);
  if (!button) return;

  button.addEventListener('click', async () => {
    const url = invoiceUrl();
    const result = $(`${prefix}online-pay-result`);
    if (!url) {
      showResult(result, 'Идэвхтэй захиалга олдсонгүй.', true);
      return;
    }

    result.hidden = true;
    setLoading(button, true, 'Шалгаж байна…');
    let options;
    try {
      if (review) {
        options = await review();
        if (!options) { setLoading(button, false); return; }
      }
      await openCheckout(url, options);
    } catch (error) {
      setLoading(button, false);
      showResult(result, error.message, true);
    }
  });

  // Back from the checkout with the browser's Back button: bfcache restores
  // the button mid-"loading".
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) setLoading(button, false);
  });
}

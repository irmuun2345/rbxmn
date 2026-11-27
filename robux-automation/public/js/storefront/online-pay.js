// Paying through Bonum's hosted checkout (QPay, bank apps, card) — the only
// way to pay. Bank transfer with an uploaded receipt was removed.
//
// The browser only ever gets a link to go to. Whether the payment counts is
// decided by Bonum's signed webhook on the server — nothing this page does or
// is redirected back with can approve an order.

import { $, showResult, setLoading } from '../common/dom.js';
import { request } from '../common/api.js';

// One lookup per page load: whether the server can take payment at all.
let methodsPromise = null;

export function onlinePaymentAvailable() {
  if (!methodsPromise) {
    methodsPromise = request('/payments/methods')
      .then((data) => Boolean(data.bonum))
      .catch(() => false);
  }
  return methodsPromise;
}

/**
 * Shows the pay button while payment is owed — or, if Bonum is not switched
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

// Bonum's checkout is an https page; the test checkout (BONUM_MOCK) is a
// path on this same site. Nothing else is ever navigated to.
function isSafeCheckoutLink(link) {
  const value = String(link || '');
  return /^https:\/\//i.test(value) || /^\/payments\/bonum\/mock-checkout\?/.test(value);
}

/**
 * Wires a "pay" button. `invoiceUrl()` returns the endpoint for the current
 * order/gift card, or null when there is none.
 */
export function initOnlinePayButton(prefix, invoiceUrl) {
  const button = $(`${prefix}online-pay-btn`);
  if (!button) return;

  button.addEventListener('click', async () => {
    const url = invoiceUrl();
    const result = $(`${prefix}online-pay-result`);
    if (!url) {
      showResult(result, 'Идэвхтэй захиалга олдсонгүй.', true);
      return;
    }

    setLoading(button, true, 'Төлбөрийн хуудас нээж байна…');
    try {
      const data = await request(url, { method: 'POST' }, 'Төлбөрийн хуудас нээж чадсангүй.');
      if (!isSafeCheckoutLink(data.followUpLink)) {
        throw new Error('Төлбөрийн хуудас нээж чадсангүй.');
      }
      // Same tab: Bonum sends the buyer back to /app#orders when they finish,
      // where the order's status will already reflect the webhook.
      window.location.assign(data.followUpLink);
    } catch (error) {
      showResult(result, error.message, true);
      setLoading(button, false);
    }
  });

  // Back from the checkout with the browser's Back button: bfcache restores
  // the button mid-"loading".
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) setLoading(button, false);
  });
}

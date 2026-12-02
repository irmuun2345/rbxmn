// «Админтай холбогдож шууд цэнэглэх» (Robux Send): once the order is paid, an
// admin sends the Robux. The buyer copies their order code and sends it to our
// Facebook page — on a phone the facebook.com link opens the Facebook app.

import { $ } from '../common/dom.js';
import { contactUrl } from './online-pay.js';

// Paid, not yet delivered: the window in which the admin needs the code.
const PAID = ['payment_submitted', 'under_review', 'payment_approved', 'fulfillment_pending', 'fulfillment_processing'];

let currentReference = '';

export async function renderContactAdmin({ deliveryMethod, status, reference }) {
  const box = $('contact-admin');
  if (!box) return;
  const show = deliveryMethod === 'robux_send' && PAID.includes(status) && Boolean(reference);
  currentReference = reference || '';
  if (!show) {
    box.hidden = true;
    return;
  }
  const url = await contactUrl();
  const link = $('contact-admin-link');
  link.hidden = !url;
  if (url) link.href = url;
  box.hidden = false;
}

export function initContactAdmin() {
  $('contact-admin-copy')?.addEventListener('click', async () => {
    const button = $('contact-admin-copy');
    try {
      await navigator.clipboard.writeText(currentReference);
      button.textContent = `✓ Хуулсан: ${currentReference}`;
    } catch {
      button.textContent = `Код: ${currentReference}`;
    }
  });
}

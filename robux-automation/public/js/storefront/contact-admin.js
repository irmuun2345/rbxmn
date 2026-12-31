// «Админтай холбогдож шууд цэнэглэх» (Robux Send): once the order is paid, an
// admin sends the Robux. The buyer copies their order code and sends it to our
// Facebook page — on a phone the facebook.com link opens the Facebook app — or
// emails it, which still works when the page is down.

import { fruitContact, supportMailto } from '../common/shop.mjs';
import { $ } from '../common/dom.js';
import { contactUrl } from './online-pay.js';

// Paid, not yet delivered: the window in which the admin needs the code.
const PAID = ['payment_submitted', 'under_review', 'payment_approved', 'fulfillment_pending', 'fulfillment_processing'];

let currentReference = '';

export async function renderContactAdmin({ deliveryMethod, status, reference }) {
  const box = $('contact-admin');
  if (!box) return;
  const fruit = deliveryMethod === 'fruit';
  const show = (fruit ? ['payment_approved','fulfillment_pending','fulfillment_processing'].includes(status)
    : ['robux_send', 'manual'].includes(deliveryMethod) && PAID.includes(status)) && Boolean(reference);
  currentReference = reference || '';
  if (!show) {
    box.hidden = true;
    return;
  }
  const url = fruit ? fruitContact : await contactUrl();
  const link = $('contact-admin-link');
  link.hidden = !url;
  if (url) link.href = url;
  $('contact-admin-email').href = supportMailto(currentReference);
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

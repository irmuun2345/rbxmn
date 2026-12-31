// Account checkout accepts exact amounts alongside the admin catalog.
import { $, renderLoading, renderEmpty, renderError } from '../common/dom.js';
import { quoteRobux, parseAmount } from '../common/shop.mjs';
import { request } from '../common/api.js';
import { formatMnt } from '../common/format.js';
import { state } from './state.js';
import { syncMethodsToAmount } from './fulfilment.js';
import {
  ladderMarkup, bestValueId, renderTopupLadder, showTopupLoading, showTopupError, takeIntent
} from './topup.js';

const PICKER_ID = 'order-package-picker';

// What this customer actually pays: the catalogue price less whatever their
// loyalty level discounts. The landing ladder shows the undiscounted figure,
// which is why the panel there carries a footnote saying so.
function displayPrice(pkg) {
  return pkg.tiered ? quoteRobux(pkg.robuxAmount, state.levelDiscountPercent).total
    : Math.round(pkg.effectivePriceMnt * (1 - state.levelDiscountPercent / 100));
}

const unitPrice = (pkg, price) => Math.round((price / pkg.robuxAmount) * 100);

export function refreshPackagePicker() {
  const container = $(PICKER_ID);
  if (!container) return;

  if (!state.packages.length) {
    renderEmpty(container, {
      icon: '◇',
      title: 'Багц алга',
      body: 'Одоогоор худалдаанд гарсан багц байхгүй байна.',
      inline: true
    });
    return;
  }

  const selected = state.packages.find((pkg) => pkg.id === state.selectedOrderPackageId);
  container.innerHTML = `
    <div class="topup-ladder">
      ${ladderMarkup(state.packages, {
        pricer: displayPrice,
        pickedId: state.selectedOrderPackageId
      })}
    </div>
    <p class="package-summary" id="order-package-summary">${summaryFor(selected)}</p>`;

  updateOrderTotalDisplay();
}

// The fact a row has no room for: what 100 Robux costs inside the package
// actually chosen. It is what makes a bigger package legible as better value
// rather than merely more expensive, and it belongs to the selection rather
// than to the catalogue — which is why it is a line under the ladder and not
// a third column inside it.
function summaryFor(pkg) {
  if (!pkg) return '';
  return `100 Robux тутам ${formatMnt(unitPrice(pkg, displayPrice(pkg)))}`;
}

function selectPackage(id) {
  if (!state.packages.some((pkg) => pkg.id === id)) return;
  $('account-quantity').value = '';
  state.customRobux = null;
  state.selectedOrderPackageId = id;

  // Only the pressed row, its former neighbour and the summary change. A full
  // re-render would rebuild the ladder under the pointer that just pressed it
  // and throw away keyboard focus with it.
  const container = $(PICKER_ID);
  const best = bestValueId(state.packages);
  container?.querySelectorAll('.topup-row').forEach((row) => {
    const picked = Number(row.dataset.packageId) === id;
    row.classList.toggle('is-picked', picked);
    row.classList.toggle('is-best', Number(row.dataset.packageId) === best);
    row.setAttribute('aria-pressed', String(picked));
  });

  const summary = $('order-package-summary');
  if (summary) {
    summary.textContent = summaryFor(state.packages.find((pkg) => pkg.id === id));
  }

  updateOrderTotalDisplay();
}

export function updateOrderTotalDisplay() {
  syncMethodsToAmount();
  const input = $('account-quantity');
  const exact = quoteRobux(state.customRobux, state.levelDiscountPercent);
  $('account-quote').textContent = exact
    ? `${exact.discountPercent}% хямдрал · ${exact.unitPrice} ₮ / Robux`
    : input.value && state.selectedOrderPackageId ? 'Special багцын үнэ'
    : input.value ? '100-аас доошгүй бүхэл тоо оруулна уу.' : '';
  if (exact || !state.selectedOrderPackageId) {
    $('order-total').textContent = exact ? formatMnt(exact.total) : '—';
    return;
  }
  const pkg = state.packages.find((item) => item.id === state.selectedOrderPackageId);
  if (!pkg) return;
  $('order-total').textContent = formatMnt(displayPrice(pkg));
}

function setQuantity() {
  state.customRobux = parseAmount($('account-quantity').value);
  // The same amount never costs more typed than picked from the list.
  const special = state.packages.filter((pkg) => !pkg.tiered && pkg.robuxAmount === state.customRobux)
    .sort((a, b) => a.effectivePriceMnt - b.effectivePriceMnt)[0];
  state.selectedOrderPackageId = special?.id ?? null;
  if (special) state.customRobux = null;
  if (state.packages.length) refreshPackagePicker();
  else updateOrderTotalDisplay();
}

export async function loadPackages() {
  if (!state.packages.length) renderLoading($(PICKER_ID), { rows: 1 });
  showTopupLoading();

  try {
    const data = await request('/packages');
    // Keep any cheaper admin promotions. An ordinary shortcut should
    // never cost more than typing the identical amount.
    state.packages = data.packages.map(pkg=>{
      const quote = quoteRobux(pkg.robuxAmount);
      return quote && quote.total <= pkg.effectivePriceMnt ? {...pkg, ...quote, tiered:true} : pkg;
    });

    // Whatever was pressed on the way in wins over the default, and it is
    // consumed as it is read — a stale intent should not reassert itself the
    // next time the catalogue refreshes.
    const intent = takeIntent();
    if (intent?.kind === 'quantity' || (intent?.kind === 'manual' && intent.unit === 'robux')) {
      $('account-quantity').value = String(intent.value);
      setQuantity();
    } else if ($('account-quantity').value) {
      setQuantity();
    } else if (intent?.kind === 'package' && state.packages.some(pkg=>pkg.id===intent.packageId)) {
      state.selectedOrderPackageId = intent.packageId;
    } else if (!state.packages.some((pkg) => pkg.id === state.selectedOrderPackageId)) {
      state.selectedOrderPackageId = state.packages[Math.min(1, state.packages.length - 1)]?.id ?? null;
    }

    refreshPackagePicker();
    renderTopupLadder();
  } catch {
    renderError($(PICKER_ID), {
      title: 'Багцууд ачаалагдсангүй',
      body: 'Үнийн мэдээлэл авч чадсангүй. Дахин оролдоно уу.',
      retry: loadPackages,
      inline: true
    });
    showTopupError(loadPackages);
  }
}

/**
 * The stored rate per 100 Robux, for the manual amount converter only. Gift
 * cards and top-ups are priced by common/shop.mjs.
 */
export async function loadPricing() {
  try {
    const data = await request('/pricing');
    state.pricePer100 = Number(data.pricePer100) || 0;
  } catch {
    state.pricePer100 = 0;
  }
}

// One delegated `click` on the picker, and that is the whole interaction
// model. The rows are real <button>s, so Enter, Space and the focus ring all
// arrive from the platform exactly as they did from the <select>.
export function initPackages() {
  $('account-quantity').addEventListener('input', setQuantity);
  $(PICKER_ID)?.addEventListener('click', (event) => {
    const row = event.target.closest('.topup-row');
    if (!row) return;
    selectPackage(Number(row.dataset.packageId));
  });
}

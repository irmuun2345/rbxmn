// /products — the price list a payment provider and a buyer both need to see.
//
// Rows come from the same /packages endpoint the checkout reads, so the
// prices here can never disagree with what an order is charged. The page
// still reads correctly without them: the table says it is loading, and the
// rest is in the markup.

import { $ } from '../common/dom.js';
import { request } from '../common/api.js';
import { formatMnt, formatNumber } from '../common/format.js';
import { initShell } from './shell.js';

initShell();

function cell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function note(text) {
  const row = document.createElement('tr');
  const td = cell(text);
  td.colSpan = 3;
  td.className = 'is-note';
  row.append(td);
  return row;
}

(async function loadPrices() {
  const rows = $('price-rows');
  try {
    const data = await request('/packages');
    const packages = [...(data.packages || [])].sort((a, b) => a.robuxAmount - b.robuxAmount);
    if (!packages.length) {
      rows.replaceChildren(note('Одоогоор худалдаанд гарсан багц алга.'));
      return;
    }
    rows.replaceChildren(
      ...packages.map((pkg) => {
        const row = document.createElement('tr');
        const per100 = Math.round((pkg.effectivePriceMnt / pkg.robuxAmount) * 100);
        const price = pkg.discountPercent > 0
          ? `${formatMnt(pkg.effectivePriceMnt)} (−${Number(pkg.discountPercent)}%)`
          : formatMnt(pkg.effectivePriceMnt);
        row.append(cell(`${formatNumber(pkg.robuxAmount)} Robux`), cell(formatMnt(per100)), cell(price));
        return row;
      })
    );
  } catch {
    rows.replaceChildren(note('Үнийн жагсаалт ачаалж чадсангүй. Хуудсаа шинэчилнэ үү.'));
  }
})();

// The per-100 rate only prices gift cards; packages carry their own prices.
(async function loadRate() {
  try {
    const data = await request('/pricing');
    const rate = Number(data.pricePer100) || 0;
    if (!rate) return;
    $('gift-rate').textContent = formatMnt(rate);
  } catch {
    /* the gift card line keeps its dash */
  }
})();

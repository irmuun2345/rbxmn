// Operator payment, delivery and refund review queue.
import { $, escapeHtml, showResult } from '../common/dom.js';
import { request, jsonBody } from '../common/api.js';
import { formatMnt, formatNumber, formatStoredDateTime } from '../common/format.js';
import { loadSalesStats, refreshSalesList } from './stats.js';
import { askRejectionReason, confirmDialog, openDialog } from './dialog.js';
import { productIcon } from './product.js';
import { setNavCount } from './nav.js';

// Mirrors src/services/order-status.js.
const STATUS_VIEW = {
  requested:              { label: 'Захиалга үүссэн',         badge: 'badge-pending' },
  awaiting_payment:       { label: 'Төлбөр хүлээж буй',       badge: 'badge-pending' },
  payment_submitted:      { label: 'Баримт илгээгдсэн',       badge: 'badge-pending' },
  under_review:           { label: 'Шалгаж байна',            badge: 'badge-pending' },
  payment_approved:       { label: 'Төлбөр баталгаажсан',     badge: 'badge-active'  },
  payment_rejected:       { label: 'Татгалзсан',              badge: 'badge-danger'  },
  fulfillment_pending:    { label: 'Хүргэлт хүлээгдэж буй',   badge: 'badge-active'  },
  fulfillment_processing: { label: 'Хүргэлт явагдаж буй',     badge: 'badge-active'  },
  refund_requested:       { label: 'Буцаалтын хүсэлт', badge: 'badge-pending' },
  refund_processing:      { label: 'Буцаалт хийж байна', badge: 'badge-pending' },
  refunded:               { label: 'Буцаасан', badge: 'badge-active' },
  completed:              { label: 'Дууссан',                 badge: 'badge-ok'  },
  failed:                 { label: 'Амжилтгүй',               badge: 'badge-danger'  },
  cancelled:              { label: 'Цуцалсан',                badge: 'badge-pending' },
  legacy:                 { label: 'Хуучин',                  badge: 'badge-pending' }
};

// Review actions belong on the states where a receipt is waiting; delivery
// actions on the states where payment has already cleared.
const AWAITING_REVIEW = ['payment_submitted', 'under_review'];
const READY_TO_DELIVER = 'fulfillment_pending';

// Why a paid automatic order has not gone out (game_passes.delivery_hold, set by
// src/services/group-delivery.js), and what the admin can make of it.
const HOLD_TEXT = {
  awaiting_join: 'Хүлээн авагч группт байхгүй байна.',
  membership_too_new: 'Группт нэгдээд хугацаа нь болоогүй байна.',
  payout_restricted: 'Roblox энэ аккаунтад группээс Robux өгөхийг зөвшөөрөхгүй байна.',
  payout_unconfirmed: 'Roblox зөвшөөрлийг баталгаажуулсангүй. Систем дахин шалгаж байна.',
  group_not_configured: 'Групп эсвэл bot тохируулаагүй байна.'
};
const holdText = (code) => HOLD_TEXT[code] || `Илгээхээс өмнө алдаа гарлаа (${code}). Robux хөдлөөгүй.`;

// The badge of an automatic order: moving by itself, stopped, or unknown.
function automaticView(order) {
  if (order.status === READY_TO_DELIVER) return order.delivery_hold
    ? { label: 'Админы үйлдэл хэрэгтэй', badge: 'badge-danger' }
    : { label: 'Автомат хүргэлт хүлээгдэж буй', badge: 'badge-active' };
  return order.status === 'fulfillment_processing' && order.fulfillment_error
    ? { label: 'Үр дүнг шалгах шаардлагатай', badge: 'badge-danger' }
    : statusView(order.status);
}

// Counted for the stat strip at the top of the page.
const IN_DELIVERY = ['payment_approved', 'fulfillment_pending', 'fulfillment_processing'];

// The buckets an admin actually thinks in. Deliberately coarser than the
// nine statuses: "is this waiting on me, on Roblox, or on nobody" is the
// question being asked, and five chips answer it where nine would just be the
// status column again.
//
// Nobody has paid for these, so there is nothing to do about them: they are
// kept off every list but their own, where a buyer's code can still be found.
const NOT_PAID = ['requested', 'awaiting_payment', 'cancelled'];
const isPaid = (order) => !NOT_PAID.includes(order.status);

const QUEUE_FILTERS = [
  { id: 'all', label: 'Бүгд', statuses: null },
  { id: 'readyFruit', label: 'Жимс хүргэх' },
  { id: 'fruit', label: 'Blox Fruits' },
  { id: 'review', label: 'Шалгах', statuses: AWAITING_REVIEW },
    { id: 'delivery', label: 'Хүргэлт', statuses: IN_DELIVERY },
  { id: 'refund', label: 'Буцаалт', statuses: ['refund_requested', 'refund_processing', 'refunded'] },
  { id: 'done', label: 'Дууссан', statuses: ['completed'] },
  { id: 'problem', label: 'Асуудалтай', statuses: ['payment_rejected', 'failed'] },
  { id: 'unpaid', label: 'Төлөөгүй', statuses: NOT_PAID }
];

// Every order the last fetch returned. The chips and the search box work over
// this rather than re-asking the server: the whole queue arrives in one
// request, so a round trip per keystroke would be slower than the list it is
// searching, and it would put the admin's own approvals a fetch behind.
let queue = [];
let activeFilter = 'all';
let searchTerm = '';

// The same rule the sales search uses, so the two boxes on this page behave
// alike: a username or a reference is matched loosely, because one is
// remembered and the other is read off a bank statement, while a Roblox id is
// matched whole — it is pasted, and '11' as a substring would pull in every
// account that merely contains it.
function matchesSearch(order, term) {
  if (!term) return true;
  const lower = term.toLowerCase();
  return String(order.username || '').toLowerCase().includes(lower)
    || (order.delivery_method === 'fruit' && String(order.name).toLowerCase().includes(lower))
    || String(order.payment_reference || '').toLowerCase().includes(lower)
    || (/^\d{4,8}$/.test(term) && String(order.phone_number || '').includes(term))
    || String(order.roblox_id) === term;
}

function matchesFilter(order, id) {
  if (id !== 'unpaid' && !isPaid(order)) return false;
  if (id === 'readyFruit') return order.delivery_method === 'fruit' && order.status === READY_TO_DELIVER;
  if (id === 'fruit') return order.delivery_method === 'fruit';
  const filter = QUEUE_FILTERS.find((entry) => entry.id === id);
  if (!filter || !filter.statuses) return true;
  return filter.statuses.includes(order.status);
}

function statusView(status) {
  return STATUS_VIEW[status] || { label: status, badge: 'badge-pending' };
}

// Receipts are served from an admin-only route, so a plain <img src> works
// inside this authenticated page but the URL is useless to anyone else.
function receiptCell(order) {
  if (!order.receipt_id) return '<small class="dim">Баримт алга</small>';

  const url = `/admin/receipts/${Number(order.receipt_id)}`;
  const extra = Number(order.receipt_count) > 1
    ? `<small class="dim">+${Number(order.receipt_count) - 1} өмнөх</small>`
    : '';
  const preview = order.receipt_mime === 'application/pdf'
    ? '<span class="receipt-thumb receipt-thumb-pdf">PDF</span>'
    : `<img class="receipt-thumb" src="${url}" alt="Төлбөрийн баримт" loading="lazy">`;
  return `<a class="receipt-link" href="${url}" target="_blank" rel="noopener noreferrer">${preview}</a>${extra}`;
}

function actionCell(order, view) {
  const refundButton = (action, label) =>
    `<button class="btn btn-sm btn-danger" type="button" data-order-id="${Number(order.id)}" data-refund="${action}">${label}</button>`;
  if (order.status === 'refund_requested') {
    return refundButton('begin', 'Буцаалт эхлүүлэх') + refundButton('delivered', 'Хүрсэн баримт бүртгэх');
  }
  if (order.status === 'refund_processing') return refundButton('refunded', 'Шилжүүлэг бүртгэх');
  const accountIssue = order.delivery_method === 'robux_send' && /^RBX-/.test(order.payment_reference)
    ? refundButton('account_issue', 'Аккаунтын асуудал') : '';
  if (order.status === 'payment_approved' && accountIssue) return accountIssue;
  if (AWAITING_REVIEW.includes(order.status)) {
    return `<button class="btn btn-sm" type="button" data-payment="${Number(order.id)}">Зөвшөөрөх</button>
            <button class="btn btn-sm btn-danger" type="button" data-reject="${Number(order.id)}">Татгалзах</button>`;
  }
  if (order.status === READY_TO_DELIVER) {
    const label = {
      fruit: 'Жимс хүргэсэн',
      group: 'Одоо шалгах',
      manual: 'Хүргэсэн',
      robux_send: 'Илгээсэн'
    }[order.delivery_method] || 'Roblox-оос шалгах';
    const manual = ['manual', 'robux_send', 'fruit'].includes(order.delivery_method) ? ' data-manual="1"' : '';
    const takeOver = order.delivery_method === 'group' && order.delivery_hold
      ? `<button class="btn btn-sm btn-ghost" type="button" data-take-over="${Number(order.id)}">Гараар хүргэх</button>` : '';
    return `<button class="btn btn-sm" type="button" data-purchased="${Number(order.id)}"${manual}>${label}</button>${takeOver}${accountIssue}`;
  }
  return `<span class="badge ${view.badge}">${escapeHtml(view.label)}</span>`;
}

// The strip counts the whole queue, never the filtered view. It is the one
// place on the page that answers "how much is outstanding", and a number that
// shrank because a search box had two letters in it would be a lie.
function renderStrip() {
  const countOf = (statuses) => queue.filter((order) => statuses.includes(order.status)).length;
  $('payment-orders').textContent = countOf(AWAITING_REVIEW);
  $('ready-orders').textContent = countOf([READY_TO_DELIVER]);
  $('ready-fruits').textContent = queue.filter(order => matchesFilter(order,'readyFruit')).length;
  // The menu badge counts only what is waiting on an admin. An unpaid order
  // is waiting on the buyer, so it is not on it.
  setNavCount('orders', countOf(['payment_submitted', 'under_review', 'payment_approved', 'fulfillment_pending', 'refund_requested', 'refund_processing']));
}

// Counts are taken within the current search, so a chip reading 0 is telling
// the truth about what pressing it would show — and is disabled rather than
// leading to an empty table.
function renderChips() {
  const searched = queue.filter((order) => matchesSearch(order, searchTerm));

  $('order-filters').innerHTML = QUEUE_FILTERS.map((filter) => {
    const count = searched.filter((order) => matchesFilter(order, filter.id)).length;
    const selected = filter.id === activeFilter;
    return `
      <button class="chip" type="button" data-order-filter="${filter.id}"
              aria-pressed="${selected}"
              ${count || selected ? '' : 'disabled'}>
        ${escapeHtml(filter.label)}
        <span class="chip-count">${count}</span>
      </button>`;
  }).join('');
}

function visibleOrders() {
  const rows = queue.filter((order) => (
    matchesSearch(order, searchTerm) && matchesFilter(order, activeFilter)
  ));
  return activeFilter === 'readyFruit' ? rows.reverse() : rows;
}

function renderOrders(orders) {
  renderStrip();
  renderChips();

  const paid = queue.filter(isPaid).length;
  $('orders-summary').textContent = activeFilter === 'unpaid'
    ? `Төлөөгүй ${orders.length} захиалга`
    : paid ? `${orders.length} / ${paid} захиалга` : '';

  if (!paid && activeFilter === 'all') {
    $('orders-list').innerHTML = '<tr><td class="empty-cell" colspan="6">Одоогоор захиалга алга.</td></tr>';
    return;
  }

  // The queue is not empty, this view of it is — a different fact, and one an
  // admin fixes by widening the filter rather than by waiting for orders.
  if (!orders.length) {
    $('orders-list').innerHTML =
      '<tr><td class="empty-cell" colspan="6">Энэ шүүлтүүрт тохирох захиалга алга.</td></tr>';
    return;
  }

  $('orders-list').innerHTML = orders.map((order) => {
    const isGroup = order.delivery_method === 'group';
    const isManual = order.delivery_method === 'manual';
    const isRobuxSend = order.delivery_method === 'robux_send';
    const view = isGroup ? automaticView(order) : statusView(order.status);
    // Robux Send is sent by hand from the bot for now, so the admin needs the
    // exact amount and who to send it to on the row itself.
    const fruit = order.delivery_method === 'fruit';
    const methodNote = fruit ? 'Blox Fruits' : isGroup
      ? 'Группээр · Автомат'
      : isManual
        ? (order.guest ? 'Админ цэнэглэнэ' : 'Админ тохируулна')
        : isRobuxSend
          ? `Robux Send · ${formatNumber(order.delivered_robux || order.price)} Robux`
          : `Pass: ${formatNumber(order.listed_price)} Robux`;
    const deliveryCell = fruit ? 'Facebook · Оператор' : order.status.startsWith('refund') ? refundInfo(order)
      : isGroup
      ? order.status === READY_TO_DELIVER && order.delivery_hold
        ? `Зогссон<small class="reject-reason">${escapeHtml(holdText(order.delivery_hold))}</small>`
        : order.status === 'fulfillment_processing' && order.fulfillment_error
          ? 'Тодорхойгүй<small class="reject-reason">Дахин бүү илгээ. «Гацсан захиалга» хэсгээс шийднэ үү.</small>'
          : 'Групп'
      : isManual
        ? 'Facebook · Админ'
        : isRobuxSend
          ? `<a href="https://www.roblox.com/users/${Number(order.roblox_id)}/profile" target="_blank" rel="noopener noreferrer">Robux Send / ${escapeHtml(order.username)}</a>`
          : !order.purchaseUrl ? "—" : `<a href="${escapeHtml(order.purchaseUrl)}" target="_blank" rel="noopener noreferrer">#${Number(order.roblox_gamepass_id)}</a>`;
    return `
      <tr>
        <td data-label="Хэрэглэгч">
          <strong>${escapeHtml(order.username)}</strong>
          <small>Roblox ID ${order.roblox_id ? escapeHtml(String(order.roblox_id)) : '—'}</small>
          ${order.phone_number ? `<small>Утас <a href="tel:${escapeHtml(order.phone_number)}">${escapeHtml(order.phone_number)}</a></small>` : ''}
          ${order.guest ? `<small>Нэвтрээгүй, нэрээр захиалсан · <a href="https://www.roblox.com/users/${Number(order.roblox_id)}/profile" target="_blank" rel="noopener noreferrer">Профайл</a></small>` : ''}
          <small>${escapeHtml(formatStoredDateTime(order.created_at))}</small>
        </td>
        <td data-label="Захиалга"><div class="ordered-product">${productIcon(fruit ? order.name : null)}<div>
          <strong>${fruit ? escapeHtml(order.name) : formatNumber(order.price)+' Robux'}</strong>
          <small>${methodNote}</small></div></div>
        </td>
        <td data-label="Төлбөр">
          <strong>${order.amount_mnt ? formatMnt(order.amount_mnt) : '—'}</strong>
          <small><span class="badge ${view.badge}">${escapeHtml(view.label)}</span></small>
          ${order.payment_reference ? `<button type="button" class="ref-code" data-copy-ref="${escapeHtml(order.payment_reference)}" title="Захиалгын дугаар хуулах">${escapeHtml(order.payment_reference)} ⧉</button>` : ''}
          ${order.rejection_reason ? `<small class="reject-reason">${escapeHtml(order.rejection_reason)}</small>` : ''}
        </td>
        <td data-label="Баримт">${receiptCell(order)}</td>
        <td data-label="Хүргэлт">${deliveryCell}${order.status === 'fulfillment_pending' && order.fulfillment_error ? `<small class="reject-reason">Bot авч чадсангүй: ${escapeHtml(order.fulfillment_error)}</small>` : ''}</td>
        <td data-label="Үйлдэл" class="action-buttons">${actionCell(order, view)}</td>
      </tr>`;
  }).join('');
}

let lastRequest = 0;
export async function loadOrders() {
  const requestId = ++lastRequest;
  try {
    const data = await request('/admin/orders', undefined, 'Захиалгын дарааллыг авч чадсангүй.');
    if (requestId !== lastRequest) return;
    queue = data.orders;
    renderOrders(visibleOrders());
  } catch (error) {
    showResult($('orders-result'), error.message, true);
  }
}

export async function loadAutomationStatus() {
  try {
    const data = await request('/admin/automation-status');
    const oauth = data.oauthConfigured ? 'OAuth холбогдсон' : 'OAuth тохируулаагүй';
    const inventory = data.inventoryVerificationConfigured
      ? `Худалдан авалт шалгах бэлэн · Seller ${data.sellerUserId}`
      : 'Худалдан авалт шалгах тохируулаагүй';
    $('automation-status').textContent = `${oauth} · ${inventory}`;
  } catch (error) {
    $('automation-status').textContent = error.message;
  }
}

function refundInfo(order) {
  const format = ms => new Date(ms).toLocaleString('sv-SE', {timeZone:'Asia/Ulaanbaatar'}).slice(0,16);
  if (order.status === 'refunded') return 'Буцаасан · ' + format(order.refunded_at);
  const at = Date.parse(order.refund_requested_at);
  const deadline = order.delivery_method === 'robux_send'
    ? '<small>Буцаах хугацаа · ' + format(at + 86400000) + ' (УБ)</small>' : '';
  const owner = order.refund_admin_id ? '<small>Хариуцсан ажилтан #' + Number(order.refund_admin_id) + '</small>' : '';
  return 'Хүсэлт · ' + format(at) + ' (УБ)' + deadline + owner;
}

async function handleRefund(button) {
  const order = queue.find(o => Number(o.id) === Number(button.dataset.orderId));
  if (!order) return;
  const action = button.dataset.refund;
  const instructions = {
    account_issue: 'Аккаунтын асуудлаас болж Robux Send хүрээгүйг баталгаажуулах уу? Хүргэлт зогсож, төлбөрийг 24 цагийн дотор буцаах хугацаа эхэлнэ.',
    begin: 'Roblox болон төлбөрийн гүйлгээг шалгана уу. Хүргэлт эхлээгүй, мөнгө буцаагаагүй нь баттай үед л үргэлжлүүлнэ үү. Амжилттай бүртгэсний дараа та анх төлсөн хэрэгсэл рүү гараар буцаана.',
    delivered: 'Зөв аккаунтад бүрэн хүрсэн өмнөх Roblox гүйлгээг шалгасан бол дугаарыг оруулна уу. Зөвхөн чат хангалтгүй. Хүсэлт хаагдаж, төлбөрийг буцаахгүй.',
    refunded: 'Буцаалтыг эхлүүлсэн ажилтан мөнгө шилжүүлсний дараа л баримтаа бүртгэнэ. Давхар шилжүүлж болохгүй.'
  };
  const evidence = ['delivered','refunded'].includes(action);
  const result = await openDialog({
    title: button.textContent, danger: true, confirmLabel: 'Баталгаажуулах',
    message: `@${order.username} · ${order.payment_reference} · ${formatMnt(order.amount_mnt)}. ${instructions[action]} Сайт мөнгө шилжүүлэхгүй.`,
    input: evidence ? {label:'Гүйлгээний дугаар',hint:'Нууц мэдээлэл бүү оруулаарай.'} : null,
    validate: v => evidence && !/^[a-zA-Z0-9_.:/-]{4,100}$/.test(v.trim()) ? 'Гүйлгээний дугаараа шалгана уу.' : null
  });
  if (result === null) return;
  button.disabled = true;
  try {
    const data = await request('/admin/orders/' + order.id + '/refund',
      jsonBody('POST', {action, confirmed:true, proof:evidence ? result.trim() : undefined}));
    showResult($('orders-result'), statusView(data.status).label);
  } catch (error) {
    showResult($('orders-result'), error.message, true);
  } finally {
    await refreshDashboard();
    button.disabled = false;
  }
}

async function refreshDashboard() {
  const button = $('refresh-orders');
  button.disabled = true;
  try {
    await Promise.all([loadOrders(), loadSalesStats().then(refreshSalesList)]);
  } finally {
    button.disabled = false;
  }
}

export function initOrders() {
  $('refresh-orders').addEventListener('click', () => {
    $('orders-result').hidden = true;
    refreshDashboard();
  });
  $('order-filters').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-order-filter]');
    if (!chip) return;
    activeFilter = chip.dataset.orderFilter;
    $('orders-result').hidden = true;
    renderOrders(visibleOrders());
    $('order-filters').querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  });

  // Redrawn on every keystroke rather than on submit: the rows are already
  // here, so there is nothing to wait for and nothing to press.
  $('order-search').addEventListener('input', (event) => {
    searchTerm = event.target.value.trim();
    $('orders-result').hidden = true;
    renderOrders(visibleOrders());
  });

  $('orders-list').addEventListener('click', async (event) => {
    const ref = event.target.closest('[data-copy-ref]');
    if (ref) {
      try {
        await navigator.clipboard.writeText(ref.dataset.copyRef);
        ref.textContent = 'Хуулсан ✓';
        setTimeout(() => { ref.textContent = ref.dataset.copyRef + ' ⧉'; }, 1400);
      } catch {
        showResult($('orders-result'), 'Дугаарыг гараар хуулна уу. ' + ref.dataset.copyRef, true);
      }
      return;
    }
    const takeOver = event.target.closest('[data-take-over]');
    if (takeOver) {
      const target = queue.find((o) => Number(o.id) === Number(takeOver.dataset.takeOver));
      if (!await confirmDialog('Гараар хүргэх үү?',
        `@${target?.username} · ${target?.payment_reference} · Автомат хүргэлт бүрмөсөн зогсоно. Robux-ыг та өөрөө хүргээд «Хүргэсэн» дарна.`,
        { confirmLabel: 'Гараар хүргэх' })) return;
      takeOver.disabled = true;
      try {
        const data = await request(`/admin/orders/${Number(takeOver.dataset.takeOver)}/take-over`, jsonBody('POST', { confirmed: true }));
        showResult($('orders-result'), data.message);
      } catch (error) {
        showResult($('orders-result'), error.message, true);
      }
      await loadOrders();
      return;
    }
    const refund = event.target.closest('[data-refund]');
    if (refund) return handleRefund(refund);
    const button = event.target.closest('[data-payment], [data-purchased], [data-reject]');
    if (!button) return;

    // A manual order has no Roblox check behind the button — pressing it is
    // the admin's word that the Robux arrived, and it cannot be undone.
    if (button.dataset.manual) {
      const target = queue.find(o=>Number(o.id)===Number(button.dataset.purchased));
      const sure = await confirmDialog(
        'Хүргэсэн гэж бүртгэх үү?',
        target?.delivery_method === 'fruit'
          ? `@${target.username} · ${target.payment_reference} · ${target.name} жимсийг тоглоом дотор хүргэсэн эсэхээ шалгана уу.`
          : `@${target.username} · ${target.payment_reference} · ${formatNumber(target.delivered_robux ?? target.price)} Robux хүргэсэн эсэхээ шалгана уу. Энэ үйлдлийг буцаах боломжгүй.`,
        { confirmLabel: button.textContent.trim() || 'Хүргэсэн' }
      );
      if (!sure) return;
    }

    const rejectId = button.dataset.reject;
    // The reason is mandatory server-side too — this prompt just saves a
    // round trip, since it's the buyer's only explanation of what to fix.
    let reason = null;
    if (rejectId) {
      reason = await askRejectionReason({
        title: 'Төлбөрийг татгалзах',
        message: 'Хэрэглэгч үүнийг шууд харна. Юуг засахыг нь тодорхой бичнэ үү.',
        placeholder: 'Жишээ: Баримт дээрх дүн таарахгүй байна'
      });
      if (reason === null) return;
    }

    button.disabled = true;
    try {
      if (rejectId) {
        await request(
          `/admin/orders/${rejectId}/reject`,
          jsonBody('POST', { reason: reason.trim() }),
          'Татгалзах үйлдэл амжилтгүй боллоо.'
        );
        showResult($('orders-result'), 'Татгалзлаа. Хэрэглэгч шинэ баримт илгээж болно.');
      } else {
        const paymentId = button.dataset.payment;
        const id = paymentId || button.dataset.purchased;
        const step = paymentId ? 'payment-received' : 'purchased';
        await request(`/admin/orders/${id}/${step}`, { method: 'PUT' }, 'Захиалгын төлөв шинэчлэгдсэнгүй.');
        showResult(
          $('orders-result'),
          (queue.find(order => String(order.id) === id)?.payment_reference || '#' + id) + ' · ' +
          (paymentId ? 'Төлбөр баталгаажлаа.' : 'Хүргэлт баталгаажлаа. Захиалга дууссан.')
        );
      }
      await refreshDashboard();
    } catch (error) {
      showResult($('orders-result'), error.message, true);
      await loadOrders();
      button.disabled = false;
    }
  });
}

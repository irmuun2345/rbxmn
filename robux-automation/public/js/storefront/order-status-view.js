/** How long an admin takes to answer. Said wherever their help is offered. */
export const ADMIN_REPLY = 'Админ 5–6 цагийн дотор хариу өгнө.';

// One vocabulary for what an order's status *looks* like.
//
// Mirrors src/services/order-status.js. It used to live inside order.js,
// which was fine while the only order on screen was the one being placed —
// but the history list shows the other nine at the same time, and two copies
// of this table would drift the first time a status was renamed.
//
// Each entry drives four things: the badge wording and colour, the position
// on the four-step payment stepper, the explanatory line under the payment
// panel, and whether the row is one the *buyer* still has to act on.

export const ORDER_STATUS_VIEW = {
  requested: {
    label: 'Захиалга үүссэн', badge: 'badge-pending', tone: 'pending', step: 2
  },
  awaiting_payment: {
    label: 'Төлбөр хүлээж байна', badge: 'badge-pending', tone: 'pending', step: 2,
    // The buyer still has to pay. This is the only kind of row worth
    // surfacing on the tab as a count.
    actionable: true
  },
  // With Bonum an order passes through these two in the same instant the
  // payment is confirmed; a buyer only sees them on an older order whose
  // bank-transfer receipt an admin is still checking.
  payment_submitted: {
    label: 'Төлбөр шалгагдаж байна', badge: 'badge-active', tone: 'active', step: 3,
    note: 'Төлбөрийг шалгаж байна.'
  },
  under_review: {
    label: 'Шалгаж байна', badge: 'badge-active', tone: 'active', step: 3,
    note: 'Таны төлбөрийг шалгаж байна.'
  },
  payment_approved: {
    label: 'Төлбөр баталгаажсан', badge: 'badge-active', tone: 'active', step: 4,
    note: 'Төлбөр баталгаажлаа. Хүргэлтэд бэлтгэж байна.'
  },
  payment_rejected: {
    label: 'Төлбөр татгалзсан', badge: 'badge-danger', tone: 'danger', step: 2,
    terminal: false, actionable: true
  },
  fulfillment_pending: {
    label: 'Хүргэлт хүлээгдэж байна', badge: 'badge-active', tone: 'active', step: 4,
    note: 'Төлбөр баталгаажлаа. Таны Robux удахгүй хүргэгдэнэ.'
  },
  fulfillment_processing: {
    label: 'Хүргэлт явагдаж байна', badge: 'badge-active', tone: 'active', step: 4,
    note: 'Robux хүргэх үйлдэл явагдаж байна.'
  },
  refund_requested: {
    label: 'Буцаалтын хүсэлт хүлээн авсан', badge: 'badge-pending', tone: 'pending', step: 4,
    note: 'Хүргэлтийг түр зогсоолоо. Оператор гүйлгээг шалгана. Game Pass аль хэдийн зарагдсан бол төлбөр буцаахгүй.'
  },
  refund_processing: {
    label: 'Буцаалт хийгдэж байна', badge: 'badge-active', tone: 'active', step: 4,
    note: 'Буцаалтыг зөвшөөрсөн. Төлбөрийг анх төлсөн хэрэгсэл рүү буцааж байна.'
  },
  refunded: {
    label: 'Төлбөр буцаасан', badge: 'badge-ok', tone: 'ok', step: 5, terminal: true,
    note: 'Төлбөрийг анх төлсөн хэрэгсэл рүү буцаалаа. Банкны хуулгаа шалгана уу.'
  },
  completed: {
    label: 'Дууссан', badge: 'badge-ok', tone: 'ok', step: 5, terminal: true,
    note: 'Таны Robux амжилттай хүргэгдлээ. Баярлалаа!'
  },
  failed: {
    label: 'Амжилтгүй', badge: 'badge-danger', tone: 'danger', step: 4, terminal: true,
    note: 'Хүргэлт амжилтгүй боллоо. Админтай холбогдоно уу.'
  },
  cancelled: {
    label: 'Цуцалсан', badge: '', tone: '', step: 2, terminal: true,
    note: 'Та захиалгаа төлөхөөсөө өмнө цуцалсан.'
  }
};

// Orders placed before the status vocabulary existed carry 'legacy'. They are
// real orders and belong in the history, so they get a view of their own
// rather than falling through as a blank badge.
const UNKNOWN_VIEW = {
  label: 'Хуучин захиалга', badge: '', tone: '', step: 5, terminal: true
};

// Paid as VIP: the group sends it within seconds, so the page watches closely
// and looks busy — for a while. QUICK_CHECKS is how many looks that lasts; an
// order still waiting after that says so instead.
const SENDING = ['payment_submitted', 'payment_approved', 'fulfillment_pending', 'fulfillment_processing'];
export const isSending = (status, method) => method === 'group' && SENDING.includes(status);
export const QUICK_CHECKS = 30;
// Still waiting when the quick checks are over: say so, promise nothing new.
const CHECKING_NOTE = 'Төлбөр баталгаажлаа. Хүргэлтийг шалгаж байна. Дахин төлөх шаардлагагүй.';
export const SENDING_TEXT = {
  label: 'Robux илгээж байна',
  note: 'Төлбөр баталгаажлаа. Robux таны хаягт орж байна. Энэ хуудас өөрөө шинэчлэгдэнэ.'
};

// Nothing has been paid yet, so the buyer may simply call it off.
export const canCancel = (status) => status === 'awaiting_payment';

// Fulfillment pending is our queue. Only a completed pass sale starts Roblox's hold.
export function canRequestRefund(status, method, reference) {
  return method === 'gamepass' && /^RBX-/.test(reference || '') &&
    ['payment_approved','fulfillment_pending'].includes(status);
}

const usableFrom = (completedAt) => {
  const at = completedAt ? Date.parse(completedAt) + 5 * 86400000 : NaN;
  return Number.isFinite(at)
    ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
    : '';
};

/** The money side of an order, on its own: "paid" says nothing of delivery. */
export function paymentLabel(status) {
  if (status === 'cancelled') return 'Цуцалсан';
  if (status === 'refunded') return 'Буцаасан';
  if (['requested', 'awaiting_payment', 'payment_rejected'].includes(status)) return 'Төлөөгүй';
  return ['payment_submitted', 'under_review'].includes(status) ? 'Шалгаж байна' : 'Төлсөн';
}

export function statusView(status, method, completedAt, requestedAt) {
  const view = ORDER_STATUS_VIEW[status] || UNKNOWN_VIEW;
  if (method === 'fruit') {
    if (status === 'completed') return {...view, label:'Жимс хүргэгдсэн', note:'Оператор Permanent Fruit жимсийг тоглоом дотор хүргэлээ.'};
    if (['payment_approved','fulfillment_pending','fulfillment_processing'].includes(status))
      return {...view, label:'Жимсний хүргэлт хүлээгдэж байна', note:'Төлбөр баталгаажлаа. Захиалгын ID-гаа Facebook хуудсанд (Cyraph Studios) эсвэл support@rbx.mn хаягаар нэг удаа илгээнэ үү.'};
  }
  if (method === 'robux_send' && ['refund_requested','refund_processing'].includes(status)) {
    const due = Date.parse(requestedAt) + 86400000;
    const deadline = Number.isFinite(due) ? new Intl.DateTimeFormat('sv-SE', {
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit', timeZone:'Asia/Ulaanbaatar'
    }).format(due) : '';
    return {...view, note: 'Аккаунтын асуудлаас болж Robux Send-ээр хүргэх боломжгүй болсныг баталгаажуулсан. Төлбөрийг 24 цагийн дотор буцаана.' +
      (deadline ? ' Хугацаа — ' + deadline + ' (УБ).' : '')};
  }
  if (method === 'manual' && ['payment_approved','fulfillment_pending','fulfillment_processing'].includes(status))
    return {...view, label:'Админы тохируулгыг хүлээж байна', note:'Төлбөр баталгаажлаа. Захиалгын кодоо манай Facebook хуудсанд (Cyraph Studios) эсвэл support@rbx.mn хаягаар илгээнэ үү. ' + ADMIN_REPLY};
  // An admin picks the way that works. Only a game pass is held by Roblox.
  if (method === 'manual' && status === 'completed') {
    const date = usableFrom(completedAt);
    return {...view, note:'Админ цэнэглэлтийг хийж дууслаа. Game Pass-аар хийсэн бол Robux эхлээд Pending хэсэгт ойролцоогоор 5 хоног байна' +
      (date ? ', ашиглах боломжтой болох тооцоолсон өдөр — ' + date : '') + '.'};
  }
  if (method === 'group' && SENDING.includes(status)) return {...view, note:CHECKING_NOTE};
  if (method === 'group' && status === 'completed')
    return {...view, note:'VIP цэнэглэлт амжилттай хүрсэн тул төлбөр буцаахгүй.'};
  if (method !== 'gamepass') return view;
  if (status === 'fulfillment_processing') return {...view, note:
    'Манай bot таны Game Pass-ийг авч байна. Гүйлгээний хариу гартал түр хүлээнэ үү.'};
  if (status === 'completed') {
    const date = usableFrom(completedAt);
    return { ...view, label: 'Game Pass зарагдсан', note:
      'Robux эхлээд Pending хэсэгт орно. Хүлээлгийн хугацаа ойролцоогоор 5 хоног. ' +
      (date ? 'Ашиглах боломжтой болох тооцоолсон өдөр — ' + date + '. ' : '') +
      'Roblox / My Transactions хэсгээс үлдэгдлээ шалгаарай. Game Pass зарагдсан тул төлбөр буцаахгүй.' };
  }
  if (['payment_approved','fulfillment_pending'].includes(status)) {
    return { ...view, label: 'Game Pass худалдан авахыг хүлээж байна',
      note: 'Төлбөр баталгаажлаа. Bot авч чадаагүй бол админ үргэлжлүүлнэ. Game Pass зарагдсаны дараа Roblox дээр 5 орчим хоног хүлээнэ.' };
  }
  return view;
}

// The gift card's own three states, in the same four fields, because gift
// cards are now rows in the same history list as orders and a list where two
// kinds of row use two colour vocabularies is a list you read twice.
//
// There is no stepper for these, so no `step`: a gift card is bought and then
// either usable or used.
export const GIFT_STATUS_VIEW = {
  awaiting_payment: {
    label: 'Төлбөр хүлээж байна', badge: 'badge-pending', tone: 'pending', actionable: true
  },
  approved: {
    label: 'Ашиглах боломжтой', badge: 'badge-ok', tone: 'ok', terminal: true,
    note: 'Төлбөр баталгаажлаа. Доорх кодыг бэлэглэх хүндээ дамжуулна уу.'
  },
  redeemed: {
    label: 'Ашигласан', badge: '', tone: '', terminal: true,
    note: 'Энэ карт ашиглагдсан. Нэг код зөвхөн нэг удаа ажиллана.'
  }
};

export function giftStatusView(status) {
  return GIFT_STATUS_VIEW[status] || UNKNOWN_VIEW;
}

// Which filter chip a history row falls under. Derived from the view rather
// than from the status string so the two kinds of row sort themselves the
// same way without the filters needing to know either vocabulary.
export function bucketFor(view, { failed = false } = {}) {
  if (failed) return 'failed';
  if (view.actionable) return 'action';
  if (view.terminal) return 'done';
  return 'progress';
}

// Anything not finished is still worth watching, so reopening it starts the
// status poll again.
export const isOpen = (status) => !statusView(status).terminal;

// The buckets the history filter offers. Order matters: it is the order the
// chips are rendered in, and 'all' has to come first.
//
// These match on the bucket bucketFor() already assigned each row, not on a
// status string — the list now carries gift cards as well as orders, and
// 'approved' means finished on one and nothing at all on the other.
export const ORDER_FILTERS = [
  { id: 'all', label: 'Бүгд' },
  { id: 'action', label: 'Хүлээгдэж буй' },
  { id: 'progress', label: 'Явагдаж байна' },
  { id: 'done', label: 'Дууссан' },
  { id: 'failed', label: 'Амжилтгүй' }
];

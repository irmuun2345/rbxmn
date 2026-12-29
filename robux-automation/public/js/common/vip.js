// One wording of where a buyer's VIP stands, shared by the checkout and the
// account page. `vip` is what GET /group/membership returns, which is also the
// `group` entry of /order/eligibility.

function day(iso) {
  // Ulaanbaatar time, whatever the device is set to.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ulaanbaatar', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(iso));
  return parts.replaceAll('-', '.');
}

const daysUntil = (iso) => Math.max(1, Math.ceil((new Date(iso) - Date.now()) / 86400000));

/** Why an amount above `max` cannot be bought as VIP right now. */
export function vipMaxText(max) {
  return max >= 100
    ? `Одоогоор ${new Intl.NumberFormat('en-US').format(max)} Robux хүртэл боломжтой. Дүнгээ багасгавал шууд цэнэглэнэ.`
    : 'Robux түр дууссан байна. Удахгүй нэмэгдэнэ, дараа дахин шалгана уу.';
}

/** @returns {{ tone: 'open'|'wait'|'blocked', badge: string, title: string, text: string }} */
export function vipView(vip) {
  const days = Number(vip.requiredDays ?? 14);
  const wait = { tone: 'wait', badge: `VIP ${days} хоног` };

  if (vip.status === 'ineligible') return {
    tone: 'blocked',
    badge: 'VIP ✕',
    title: 'VIP цэнэглэлт боломжгүй.',
    text: 'Roblox таны аккаунтад группээс Robux авахыг зөвшөөрөхгүй байна (Ineligible for the group payout). Өөр аргаар цэнэглэнэ үү.'
  };
  if (vip.status === 'unknown') return {
    ...wait,
    title: 'VIP төлөв тодорхойгүй байна.',
    text: 'Roblox дээр шалгаж чадсангүй. Түр хүлээгээд дахин шалгана уу.'
  };
  if (vip.status === 'not_member') return {
    ...wait,
    title: 'Та манай группт нэгдээгүй байна.',
    text: `Группт нэгдсэнээс хойш ${days} хоногийн дараа Roblox зөвшөөрвөл VIP нээгдэнэ.`
  };
  if (vip.eligible) return {
    tone: 'open',
    badge: 'VIP ✓',
    title: 'VIP эрх нээлттэй.',
    text: 'Админд бичихгүйгээр шууд цэнэглэнэ.'
  };

  return {
    ...wait,
    title: vip.unlocksAt ? `VIP ${day(vip.unlocksAt)}-нд нээгдэх боломжтой.` : 'VIP эрх нээгдээгүй байна.',
    text: (vip.unlocksAt ? `${daysUntil(vip.unlocksAt)} хоног үлдлээ.` : `Группт ${days} хоног гишүүн байсны дараа Roblox зөвшөөрвөл нээгдэнэ.`)
      + (vip.estimated ? ' Группт нэгдсэн огноо тодорхойгүй тул үүнээс эрт нээгдэж магадгүй.' : '')
  };
}

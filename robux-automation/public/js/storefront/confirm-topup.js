import { formatMnt, formatNumber } from '../common/format.js';
import { signInHere } from './oauth.js';
import { ADMIN_REPLY } from './order-status-view.js';

// An admin working on somebody's game does it with a game pass, so Roblox holds
// the Robux. Two separate waits: the reply first, then this.
export const PENDING_WAIT = 'Game Pass зарагдсанаас хойш Robux ойролцоогоор 5 хоног Pending төлөвт байж, дараа нь ашиглах боломжтой болно.';
const SEND_CODE = 'Төлсний дараа захиалгын кодоо манай Facebook хуудсанд (Cyraph Studios) эсвэл support@rbx.mn хаягаар илгээнэ үү. ';
// The review already says everything about these; a second window would repeat it.
const ONE_WINDOW = ['manual', 'fruit', 'robux_send'];

// What the buyer has to know at the moment of paying: when the Robux arrive.
// `firstTopup` is undefined when we could not tell, and is then not claimed.
export function payNotice(method, firstTopup, guest = false) {
  if (method === 'gamepass') return {
    title: 'Robux 5 хоногийн дараа орно',
    text: (firstTopup
      ? 'Анх удаагаа цэнэглүүлж буй учир Robux ойролцоогоор 5 хоногийн дараа хаягт орно.'
      : 'Энгийн цэнэглэлт сонгосон учир Robux ойролцоогоор 5 хоногийн дараа хаягт орно.')
      + ' Төлмөгц bot таны Game Pass-ийг авна. Энэ хугацаанд Roblox дээр Pending гэж харагдана.'
  };
  if (method === 'group') return {
    title: 'Robux шууд орно',
    text: 'Таны VIP эрх нээлттэй. Төлбөр баталгаажмагц Robux хаягт автоматаар орно.'
  };
  if (method === 'manual' && guest) return {
    title: 'Админ цэнэглэж өгнө',
    text: SEND_CODE + ADMIN_REPLY + ' Админ Game Pass ашиглавал Robux 5 орчим хоног Pending төлөвт байна.'
  };
  if (method === 'manual') return {
    title: 'Админ тохируулж өгнө',
    text: SEND_CODE + ADMIN_REPLY + ' Админ тоглоом, Game Pass-ийг тань тохируулна. ' + PENDING_WAIT
  };
  if (method === 'fruit') return {
    title: 'Оператор хүргэнэ',
    text: SEND_CODE + 'Robux нэмэгдэхгүй. Оператор Permanent Fruit жимсийг тоглоом дотор хүргэнэ.'
  };
  return {
    title: 'Кодоо админд илгээнэ үү',
    text: SEND_CODE + 'Админ 5–15 минутад Robux илгээнэ. Аккаунтын асуудлаас болж хүргэх боломжгүйг баталгаажуулснаас хойш 24 цагийн дотор төлбөрийг буцаана.'
  };
}

// The popup over the payment window. True when the buyer goes on to pay.
async function showPayNotice({ title, text }) {
  const popup = document.createElement('dialog');
  popup.className = 'rbx-review rbx-notice';
  popup.setAttribute('aria-labelledby', 'notice-title');
  popup.setAttribute('aria-describedby', 'notice-text');
  popup.innerHTML = `
    <form method="dialog" class="review-content">
      <h2 id="notice-title"></h2>
      <p id="notice-text"></p>
      <button class="review-ok" value="pay">Ойлголоо, төлөх</button>
      <button value="cancel">Буцах</button>
    </form>`;
  popup.querySelector('h2').textContent = title;
  popup.querySelector('p').textContent = text;
  document.body.append(popup);
  const closed = new Promise((resolve) => popup.addEventListener('close', resolve, { once: true }));
  try {
    popup.showModal();
    await closed;
    return popup.returnValue === 'pay';
  } finally { popup.remove(); }
}

// The payment window: who receives it, what it costs, then «Төлбөр төлөх» and
// the notice above. No "do not show again" flag. Every order, including a
// retry from history, has its own review. Closing or Escape cancels it.
// `guest` is a buyer who only typed a username: { displayName, avatar } of the
// account it belongs to, so a mistyped name is noticed before paying. `fixed`
// is an order that exists already, whose recipient can no longer be changed.
export async function confirmTopup({ username, method, robux, amountMnt, productName, switchAccount, firstTopup, informed = false, guest = null }) {
  if (!username) throw new Error('Аккаунтаа дахин шалгахын тулд хуудсаа шинэчилнэ үү.');
  const fruit = method === 'fruit';
  if (fruit && !productName) throw new Error('Бүтээгдэхүүнээ дахин шалгана уу.');
  const vip = method === 'group';
  const [kicker, headline, sub, art] = {
    fruit: ['BLOX FRUITS', 'Permanent', 'Тоглоом дотор хүргэнэ', 'wizard'],
    group: ['VIP · ШУУД', 'Шууд цэнэглэлт', 'Автомат хүргэлт', 'success-thumbs'],
    robux_send: ['ROBUX SEND', '5–15 минут', 'Админ илгээнэ', 'success-thumbs'],
    manual: guest ? ['АДМИН ЦЭНЭГЛЭНЭ', '5–6 цаг', 'дотор хариу өгнө', 'alert-red']
      : ['АДМИН · PENDING ROBUX', '5 хоног', 'орчим хүлээнэ', 'alert-red']
  }[method] || ['АНХААР · PENDING ROBUX', '5 хоног', 'орчим хүлээнэ', 'alert-red'];
  const dialog = document.createElement('dialog');
  dialog.className = 'rbx-review' + (fruit ? ' is-fruit' : vip || method === 'robux_send' ? ' is-vip' : '');
  dialog.setAttribute('aria-labelledby', 'review-title');
  dialog.setAttribute('aria-describedby', 'review-desc');
  dialog.innerHTML = `
    <form method="dialog">
      <div class="review-banner">
        <div><small>${kicker}</small>
        <h2 id="review-title">${headline}</h2>
        <b>${sub}</b></div>
        <img src="/img/avatars/${art}.webp" alt="">
      </div>
      <div class="review-content">
        <p id="review-desc"></p>
        <div class="review-recipient">
          <small>Хүлээн авах Roblox аккаунт</small>
          <img class="review-avatar" alt="" width="64" height="64" hidden>
          <strong dir="ltr"></strong>
          <span class="review-display" hidden></span>
          <button type="button" value="switch">${guest ? 'Нэрээ засах' : 'Өөр аккаунтаар нэвтрэх'}</button>
        </div>
        <div class="review-total"><b></b><strong></strong></div>
        <button type="button" class="review-ok">Төлбөр төлөх</button>
        <button value="cancel">Буцах</button>
      </div>
    </form>`;
  const find = (selector) => dialog.querySelector(selector);
  find('#review-desc').textContent = method === 'gamepass'
    ? 'Хүргэлт эхлэхээс өмнө буцаалт хүсэж болно. Game Pass зарагдаж Robux Pending хэсэгт орсны дараа төлбөр буцаахгүй. Дахин төлөх шаардлагагүй.'
    : vip ? `VIP шууд цэнэглэлт боломжтой. Төлбөр баталгаажмагц Robux-ыг @${username} хаягт автоматаар илгээнэ. Амжилттай хүрсэн бол төлбөр буцаахгүй.`
    : (guest && !fruit ? 'Энэ зөв аккаунт мөн эсэхийг шалгаарай. ' : '') + payNotice(method, firstTopup, Boolean(guest)).text;
  find('.review-recipient strong').textContent = '@' + username;
  if (guest?.avatar) {
    find('.review-avatar').src = guest.avatar;
    find('.review-avatar').hidden = false;
  }
  if (guest?.displayName && guest.displayName !== username) {
    find('.review-display').textContent = guest.displayName;
    find('.review-display').hidden = false;
  }
  find('.review-total b').textContent = fruit ? productName : formatNumber(robux) + ' Robux';
  find('.review-total strong').textContent = formatMnt(amountMnt);
  const payButton = find('.review-ok');
  find('button[value=switch]').hidden = Boolean(guest?.fixed);
  find('button[value=switch]').onclick = () => dialog.close(guest ? 'cancel' : 'switch');
  payButton.onclick = async () => {
    if (informed || ONE_WINDOW.includes(method) || await showPayNotice(payNotice(method, firstTopup, Boolean(guest)))) dialog.close('pay');
    else payButton.focus();
  };
  document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
  try {
    dialog.showModal();
    payButton.focus({preventScroll:true});
    await closed;
    if (dialog.returnValue === 'switch') await (switchAccount ? switchAccount() : signInHere('/#checkout'));
    return dialog.returnValue === 'pay';
  } finally { dialog.remove(); }
}

export function rememberCheckout(id) {
  try { sessionStorage.setItem('rbxmn:checkout-return', String(id)); } catch {}
}
export function takeCheckout() {
  try {
    const id = sessionStorage.getItem('rbxmn:checkout-return');
    sessionStorage.removeItem('rbxmn:checkout-return');
    return id;
  } catch { return null; }
}

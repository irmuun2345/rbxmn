// "Join our group" on the order screen.
//
// Roblox pays group funds only to members of 14+ days, so the earlier a buyer
// joins, the sooner Шуурхай opens for them. The buyer clicks through to the
// group page and sends a join request; when they come back to this tab,
// /group/membership accepts that request on the spot and the card turns into
// the countdown.

import { $ } from '../common/dom.js';
import { request } from '../common/api.js';

let watching = false;
let checking = false;
let retries = 0;
let retryTimer = null;

function render(data) {
  const card = $('group-invite');
  if (!card) return;

  if (!data?.success) {
    card.hidden = true;
    return;
  }

  if (!data.isMember) {
    card.hidden = !data.groupUrl;
    if (data.groupUrl) $('group-invite-link').href = data.groupUrl;
    $('group-invite-link').hidden = false;
    $('group-invite-text').textContent = watching
      ? 'Нэгдэх хүсэлтээ илгээсний дараа энэ хуудас руу буцаж ирээрэй — бид шууд баталгаажуулна.'
      : `Манай группд одоо нэгдвэл ${data.requiredDays || 14} хоногийн дараа Шуурхай цэнэглэлт нээгдэж, дараагийн захиалга шууд орно.`;
    // Back on the page but no request yet — Roblox can take a few seconds to
    // show it, or the buyer is still clicking. Look again for a minute.
    if (watching && retries < 12) {
      retries += 1;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(checkGroupInvite, 5000);
    }
    return;
  }

  // A member: show where their clock stands only if we were the ones asking
  // them to join — otherwise the card has nothing to say.
  if (!watching) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  $('group-invite-link').hidden = true;
  $('group-invite-text').textContent = data.eligible
    ? '✓ Группд нэгдсэн. Шуурхай цэнэглэлт нээлттэй.'
    : `✓ Группд нэгдлээ. Шуурхай цэнэглэлт ${data.daysRemaining} хоногийн дараа нээгдэнэ.`;
  watching = false;
}

export async function checkGroupInvite() {
  if (checking) return;
  checking = true;
  try {
    render(await request('/group/membership'));
  } catch {
    // Not worth an error on the payment screen; the card just stays as it is.
  } finally {
    checking = false;
  }
}

export function hideGroupInvite() {
  watching = false;
  clearTimeout(retryTimer);
  const card = $('group-invite');
  if (card) card.hidden = true;
}

export function initGroupInvite() {
  $('group-invite-link')?.addEventListener('click', () => {
    watching = true;
    retries = 0;
    $('group-invite-text').textContent =
      'Нэгдэх хүсэлтээ илгээсний дараа энэ хуудас руу буцаж ирээрэй — бид шууд баталгаажуулна.';
  });

  // Coming back from the Roblox tab is the moment the request exists.
  const onReturn = () => {
    if (watching && document.visibilityState === 'visible') checkGroupInvite();
  };
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
}

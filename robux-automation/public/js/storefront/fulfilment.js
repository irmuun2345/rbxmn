// How this buyer's Robux will be delivered — the buyer picks one of three
// named methods:
//
//   group      — Шууд цэнэглэлт: group payout. Only shown to returning
//                buyers, and locked with a countdown until their group
//                membership matures.
//   robux_send — Админтай холбогдож шууд цэнэглэх (Robux Send): the bot
//                sends Robux to a friend; after paying, the buyer sends their
//                order code to our Facebook page. Capped.
//   gamepass   — Энгийн цэнэглэлт: the bot buys the buyer's game pass;
//                Robux arrive after Roblox's pending period.
//
// Which methods exist for this buyer comes from /order/eligibility. The
// server re-checks everything when the order is placed; this file only
// decides what the page shows.

import { vipView, vipMaxText } from '../common/vip.js';
import { $, showResult, setLoading } from '../common/dom.js';
import { request, jsonBody } from '../common/api.js';
import { formatNumber } from '../common/format.js';
import { state } from './state.js';

const METHOD_FIELDS = {
  gamepass: 'method-gamepass-fields',
  group: 'method-group-fields',
  robux_send: 'method-robux-send-fields'
};

export function setMethod(method) {
  state.method = method;
  Object.entries(METHOD_FIELDS).forEach(([name, id]) => {
    const fields = $(id);
    if (fields) fields.hidden = method !== name;
  });
  document.querySelectorAll('#method-picker [data-method]').forEach((card) => {
    const picked = card.dataset.method === method;
    card.setAttribute('aria-checked', String(picked));
    card.tabIndex = picked ? 0 : -1;
  });
  $('create-order-btn').textContent = 'Захиалга үүсгэх';
  renderSetup();
  updateCreateButtonState();
  if (method === 'gamepass') loadExperienceReadiness();
}

function selectedPackageRobux() {
  if (state.customRobux) return state.customRobux;
  const pkg = state.packages.find((item) => item.id === state.selectedOrderPackageId);
  return pkg ? Number(pkg.robuxAmount) : 0;
}

function groupText(group) {
  const view = vipView(group || { status: 'unknown' });
  return `${view.title} ${view.text}`;
}

// Why the order cannot be placed right now, or null when it can. Kept as a
// message rather than a boolean because the button stays clickable.
export function orderBlockedReason() {
  if (!state.method) return 'Түр хүлээнэ үү, мэдээлэл ачаалж байна…';

  if (state.method === 'group') {
    const group = state.methods?.group;
    if (!group?.eligible) {
      return groupText(group);
    }
    return overVipMax() ? vipMaxText(group.maxRobux) : null;
  }

  if (state.method === 'robux_send') {
    const send = state.methods?.robuxSend;
    if (!send?.available) return 'Энэ арга одоогоор боломжгүй байна. Өөр аргаар захиална уу.';
    const robux = selectedPackageRobux();
    if (robux && robux > send.orderLimit) {
      return `Энэ аргаар одоогоор ${formatNumber(send.orderLimit)} Robux хүртэл авах боломжтой. Жижиг багц сонгоно уу.`;
    }
    if (state.robuxSendFriend !== true) {
      return 'Эхлээд bot-ыг Roblox дээр найзаар нэмээд «Шалгах» дарна уу.';
    }
    return null;
  }

  if (state.method !== 'gamepass') return null;

  // The route is closed platform-side. Nothing the buyer does today reopens
  // it, but the alternative route matures on its own within a couple of
  // weeks — so the honest instruction is to come back, not to act.
  if (state.gamepassDisabled) {
    return 'Энэ аккаунтаар одоогоор захиалга хүлээн авах боломжгүй байна. '
      + 'Хэдэн өдрийн дараа дахин оролдоно уу — тохиргоо автоматаар бэлэн болно.';
  }
  if (!state.authorizedUniverseIds.length) {
    // An empty list means Roblox granted us game-pass:write on no experience.
    // That is two different situations wearing one face: the buyer owns none,
    // or — far more common — they own one and did not tick it in the consent
    // screen's experience picker. Nothing here can tell the cases apart,
    // because the empty grant is all Roblox tells us.
    return 'Эхлээд Roblox тоглоомоо сонгоно уу.';
  }
  if (state.authorizedUniverseIds.length > 1 && !$('gamepass-universe').value) {
    return 'Аль тоглоом дээрээ хүлээн авахаа сонгоно уу.';
  }

  // The bot has to be able to enter the experience before a pass on it can be
  // bought. The server enforces this again at order time; this only saves a
  // round trip and points at the checklist.
  const readiness = state.experienceReadiness[selectedUniverseId()];
  if (!readiness) return 'Тоглоомын тохиргоог шалгаж байна…';
  if (!readiness.ready) {
    return readiness.message || readiness.error || 'Доорх алхмуудыг дуусгаад «Шалгах» дарна уу.';
  }
  return null;
}

// Whether ordering is held up by the buyer's own game, and if so what the
// step-by-step guide (web/app/GameGuide.svelte) should open on: null, or
// `{ problems }`, empty when no game has been chosen yet.
export function gameGuideNeeded() {
  if (state.method !== 'gamepass' || state.gamepassDisabled) return null;
  if (!state.authorizedUniverseIds.length) return { problems: [] };
  const readiness = state.experienceReadiness[selectedUniverseId()];
  return readiness && !readiness.ready && !readiness.error 
    ? { problems: readiness.problems, universeId: selectedUniverseId() } : null;
}

export function openGameGuide(detail = gameGuideNeeded() || {}) {
  window.dispatchEvent(new CustomEvent('game-guide', { detail: { proceed: useCheckedGame, ...detail } }));
}

// The guide's own check passed: this is the game to order on.
export async function useCheckedGame(universeId) {
  if (state.authorizedUniverseIds.length > 1) $('gamepass-universe').value = universeId;
  await loadExperienceReadiness({ announce: true });
}

// The experience the order would be placed on: the buyer's pick, or the only
// one there is.
function selectedUniverseId() {
  if (state.authorizedUniverseIds.length === 1) return state.authorizedUniverseIds[0];
  return $('gamepass-universe').value || '';
}

// Draws the checklist for the selected experience. Hidden whenever there is
// nothing to set up: another route, no experience, or no choice made yet.
function renderSetup() {
  const panel = $('gamepass-setup');
  const universeId = selectedUniverseId();
  const readiness = state.experienceReadiness[universeId];
  // Only shown when there is something to fix: the experience is known to be
  // closed to the bot, or the check itself failed. A buyer whose game is already
  // open — or whose check is still in flight — is not told about it.
  const needsAttention = Boolean(readiness) && (Boolean(readiness.error) || !readiness.ready);
  const show = state.method === 'gamepass' && !state.gamepassDisabled
    && Boolean(universeId) && needsAttention;
  panel.hidden = !show;
  if (!show) return;

  // Offered while the experience is still private.
  $('gamepass-make-public').hidden = Boolean(readiness.error) || readiness.isPublic !== false;
  $('gamepass-problems').replaceChildren(...(readiness.problems || []).map(({ title, text }) => {
    const item = document.createElement('li');
    const name = document.createElement('strong');
    const how = document.createElement('p');
    name.textContent = title;
    how.textContent = text;
    item.append(name, how);
    return item;
  }));
}

// Asks Roblox, via the server, where the buyer's experiences stand.
export async function loadExperienceReadiness({ announce = false } = {}) {
  if (state.method !== 'gamepass' || state.gamepassDisabled || !state.authorizedUniverseIds.length) {
    renderSetup();
    return;
  }
  const result = $('gamepass-setup-result');
  try {
    const data = await request('/gamepass/readiness', undefined, 'Тоглоомын тохиргоог шалгаж чадсангүй.');
    (data.experiences || []).forEach((experience) => {
      state.experienceReadiness[String(experience.universeId)] = experience;
    });
    if (announce) {
      const readiness = state.experienceReadiness[selectedUniverseId()];
      // The setup panel hides itself once the game is ready, so the good
      // news goes under the order button instead of inside the vanished panel.
      if (readiness?.ready) showResult($('create-result'), 'Бэлэн боллоо. Одоо захиалга үүсгэж болно.');
      else if (readiness?.error) showResult(result, readiness.error, true);
      else result.hidden = true;
    }
  } catch (error) {
    if (announce) showResult(result, error.message, true);
  }
  renderSetup();
  updateCreateButtonState();
}

// The button stays enabled and focusable, and says what is wrong when
// pressed. A greyed-out control announces that something is off without ever
// saying what, and drops out of the tab order while doing it.
export function updateCreateButtonState() {
  const blocked = orderBlockedReason();
  const button = $('create-order-btn');
  button.disabled = false;
  button.setAttribute('aria-disabled', String(Boolean(blocked)));

  const notice = $('gamepass-blocked');
  const universeBlocked = state.method === 'gamepass'
    && state.gamepassDisabled;
  notice.hidden = !universeBlocked;
  if (universeBlocked) notice.textContent = blocked;
  $('gamepass-admin-help').hidden = Boolean(universeBlocked);
  $('gamepass-need-game').hidden = state.method !== 'gamepass' || state.gamepassDisabled
    || state.authorizedUniverseIds.length > 0;
}

// Populates the experience picker. One authorized experience is not a choice,
// so the server picks it and the field stays hidden; the selector only
// appears when there is genuinely something to decide.
function applyGamepassAvailability(gamepass) {
  if (!gamepass) return;
  state.gamepassDisabled = Boolean(gamepass.disabled);
  state.authorizedUniverseIds = (gamepass.universeIds || []).map(String);

  const field = $('gamepass-universe-field');
  const select = $('gamepass-universe');
  field.hidden = !gamepass.needsUniverseChoice;

  if (gamepass.needsUniverseChoice) {
    select.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Сонгоно уу';
    select.append(placeholder);
    state.authorizedUniverseIds.forEach((universeId) => {
      const option = document.createElement('option');
      option.value = universeId;
      option.textContent = `Тоглоом #${universeId}`;
      select.append(option);
    });
  }
  updateCreateButtonState();
}

// Messenger is the help desk. Every "Тусламж" link on the page points there,
// and they stay hidden if it is not configured.
function renderSupportLinks(url) {
  document.querySelectorAll('.support-link').forEach((link) => {
    if (url) link.href = url;
    if (link.classList.contains('btn')) link.hidden = !url;
  });
}

// Шууд: open, or why it is not.
function renderGroupFields(group) {
  const card = document.querySelector('#method-picker [data-method="group"]');
  card.hidden = !group?.visible;
  if (!group?.visible) return;

  const note = card.querySelector('[data-method-note]');
  const open = vipOpen();
  $('method-picker').dataset.vip = open ? 'open' : 'closed';
  card.classList.toggle('is-locked', !open);
  card.setAttribute('aria-disabled', String(!open));

  const view = vipView(group);
  note.textContent = open ? 'Админы оролцоогүй шууд орно'
    : `🔒 ${overVipMax() ? vipMaxText(group.maxRobux) : view.title}`;
  $('group-status-text').textContent = groupText(group);
}

// VIP is straight away and needs no admin, so nothing else is offered.
// Closed for an amount above what the group can send right now.
const overVipMax = () => {
  const max = state.methods?.group?.eligible ? state.methods.group.maxRobux : null;
  return max !== null && max !== undefined && selectedPackageRobux() > max;
};
const vipOpen = () => Boolean(state.methods?.group?.visible && state.methods.group.eligible) && !overVipMax();

function renderMethodCards() {
  const { gamepass, group, robuxSend } = state.methods;
  document.querySelector('#method-picker [data-method="gamepass"]').hidden =
    Boolean(gamepass?.disabled) || vipOpen();
  renderGroupFields(group);
  renderRobuxSendFields(robuxSend);
}

/** The amount changed, which can open or close VIP. */
export function syncMethodsToAmount() {
  if (!state.methods) return;
  const wasOpen = $('method-picker').dataset.vip === 'open';
  if (wasOpen === vipOpen()) return;
  renderMethodCards();
  setMethod(defaultMethod(state.methods));
  if (state.methods.robuxSend?.available && !vipOpen()) checkRobuxSendFriend();
}

function renderRobuxSendFields(send) {
  const card = document.querySelector('#method-picker [data-method="robux_send"]');
  card.hidden = !send || Boolean(send.disabled) || vipOpen();
  if (card.hidden) return;
  card.classList.toggle('is-locked', !send.available);
  if (send.botProfileUrl) $('robux-send-bot-link').href = send.botProfileUrl;
  $('robux-send-limit-text').textContent = send.available
    ? `Нэг удаад ${formatNumber(send.orderLimit)} Robux хүртэл · энэ сард танд ${formatNumber(send.buyerRemaining)} Robux үлдсэн.`
    : 'Энэ арга одоогоор дүүрсэн байна. Өөр аргаар захиална уу.';
}

// Once the bot is a friend there is nothing left to do here: the add-friend
// and «Шалгах» buttons go away and «Найз боллоо» stays, highlighted.
function renderFriendConfirmed() {
  const result = $('robux-send-result');
  $('robux-send-actions').hidden = true;
  result.textContent = '✓ Найз боллоо. Одоо захиалга үүсгэж болно.';
  result.className = 'notice success';
  result.hidden = false;
}

// Asks the server whether the buyer is friends with the bot. The server also
// accepts a pending friend request from the buyer, so pressing «Шалгах»
// after sending the request is the whole setup.
async function checkRobuxSendFriend({ announce = false } = {}) {
  const result = $('robux-send-result');
  try {
    const data = await request('/robux-send/status?checkFriend=1', undefined, 'Шалгаж чадсангүй.');
    state.robuxSendFriend = data.isFriend;
    if (state.methods) {
      state.methods.robuxSend = { ...state.methods.robuxSend, ...data };
      renderRobuxSendFields(state.methods.robuxSend);
    }
    if (data.isFriend) renderFriendConfirmed();
    else $('robux-send-actions').hidden = false;
    if (!data.isFriend && announce) {
      if (data.isFriend === false) showResult(result, 'Bot-тай найз болоогүй байна. Найзын хүсэлт илгээгээд дахин шалгана уу.', true);
      else showResult(result, 'Roblox хариу өгсөнгүй. Дахин оролдоно уу.', true);
    }
  } catch (error) {
    if (announce) showResult(result, error.message, true);
  }
  updateCreateButtonState();
}

// Which method is selected when the panel first draws: Шууд (group) if it is
// open (no wait, no cap), else Шуурхай (Robux Send), else the game pass.
function defaultMethod(methods) {
  if (vipOpen()) return 'group';
  if (methods.robuxSend?.available) return 'robux_send';
  if (methods.gamepass?.available || methods.gamepass?.universeIds?.length) return 'gamepass';
  return methods.robuxSend && !methods.robuxSend.disabled ? 'robux_send' : 'gamepass';
}

export async function loadFulfillmentRoute() {
  try {
    const data = await request('/order/eligibility');
    state.messengerUrl = data.supportUrl || data.messengerUrl || null;
    renderSupportLinks(state.messengerUrl);
    applyGamepassAvailability(data.gamepass);

    if (!data.methods) {
      // The server could not work the methods out (Roblox down). Offer the
      // game pass, which needs nothing from Roblox to be shown.
      state.methods = null;
      document.querySelector('#method-picker [data-method="gamepass"]').hidden = false;
      setMethod('gamepass');
      return;
    }

    state.methods = data.methods;
    renderMethodCards();

    // Keep the buyer's own pick across refreshes if it still exists.
    const current = state.method;
    const stillShown = current
      && !document.querySelector(`#method-picker [data-method="${current}"]`)?.hidden;
    setMethod(stillShown ? current : defaultMethod(data.methods));

    if (data.methods.robuxSend?.available && !vipOpen()) checkRobuxSendFriend();
  } catch {
    state.methods = null;
    document.querySelector('#method-picker [data-method="gamepass"]').hidden = false;
    setMethod('gamepass');
  }
}

export function initFulfilment() {
  $('method-picker').addEventListener('click', (event) => {
    const card = event.target.closest('[data-method]');
    if (!card || card.hidden) return;
    setMethod(card.dataset.method);
  });

  $('robux-send-check').addEventListener('click', async () => {
    const button = $('robux-send-check');
    setLoading(button, true, 'Шалгаж байна…');
    try {
      await checkRobuxSendFriend({ announce: true });
    } finally {
      setLoading(button, false);
    }
  });

  $('gamepass-universe').addEventListener('change', () => {
    renderSetup();
    updateCreateButtonState();
  });

  $('gamepass-choose-game').addEventListener('click', () => openGameGuide());
  $('gamepass-setup-guide').addEventListener('click', () => openGameGuide());

  // EXPERIMENT: let the server try the Private / Public switch via
  // universe:write. On refusal the message says to do it by hand.
  $('gamepass-make-public').addEventListener('click', async () => {
    const button = $('gamepass-make-public');
    const result = $('gamepass-setup-result');
    const universeId = selectedUniverseId();
    setLoading(button, true, 'Public болгож байна…');
    try {
      const data = await request(
        '/gamepass/make-public',
        jsonBody('POST', { universeId }),
        'Public болгож чадсангүй.'
      );
      if (data.readiness) state.experienceReadiness[universeId] = data.readiness;
      // Ready means the panel is about to hide, so say so under the button.
      if (data.readiness?.ready) showResult($('create-result'), 'Бэлэн боллоо. Одоо захиалга үүсгэж болно.');
      else showResult(result, 'Тоглоом Public боллоо.');
    } catch (error) {
      showResult(result, error.message, true);
    } finally {
      setLoading(button, false);
      renderSetup();
      updateCreateButtonState();
    }
  });

  // The setup happens on Roblox, in another tab. When
  // the buyer comes back here, check again straight away — they should not
  // have to find and press «Шалгах» for the panel to notice. Only while the
  // panel is showing (something still to fix), and not more than every few
  // seconds however often the tab is switched.
  let lastAutoCheck = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if ($('gamepass-setup').hidden) return;
    if (Date.now() - lastAutoCheck < 5000) return;
    lastAutoCheck = Date.now();
    loadExperienceReadiness({ announce: true });
  });

  // The buyer can also ask by hand. Rechecks every granted experience, not
  // just the selected one: it is one request.
  $('gamepass-setup-check').addEventListener('click', async () => {
    const button = $('gamepass-setup-check');
    setLoading(button, true, 'Шалгаж байна…');
    try {
      await loadExperienceReadiness({ announce: true });
    } finally {
      setLoading(button, false);
    }
  });
}

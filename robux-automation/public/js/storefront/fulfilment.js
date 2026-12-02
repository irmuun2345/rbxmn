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
  const pkg = state.packages.find((item) => item.id === state.selectedOrderPackageId);
  return pkg ? Number(pkg.robuxAmount) : 0;
}

// Why the order cannot be placed right now, or null when it can. Kept as a
// message rather than a boolean because the button stays clickable.
export function orderBlockedReason() {
  if (!state.method) return 'Түр хүлээнэ үү, мэдээлэл ачаалж байна…';

  if (state.method === 'group') {
    const group = state.methods?.group;
    if (group?.newUser) return newUserGroupText(group);
    if (!group?.eligible) {
      return group?.isMember
        ? `Шууд цэнэглэлт ${group.daysRemaining} хоногийн дараа нээгдэнэ. Одоохондоо өөр аргаар захиална уу.`
        : 'Шууд цэнэглэлт ашиглахын тулд эхлээд манай группд нэгдэнэ үү.';
    }
    return null;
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
    return 'Roblox-д нэвтрэхдээ тоглоомоо сонгоогүй байна. Дахин нэвтэрч, '
      + 'зөвшөөрөх хуудсан дээр тоглоомоо тэмдэглэнэ үү.';
  }
  if (state.authorizedUniverseIds.length > 1 && !$('gamepass-universe').value) {
    return 'Аль тоглоом дээрээ хүлээн авахаа сонгоно уу.';
  }

  // The experience has to be public and rated before a pass on it can be
  // bought. The server enforces this again at order time; this only saves a
  // round trip and points at the checklist.
  const readiness = state.experienceReadiness[selectedUniverseId()];
  if (!readiness) return 'Тоглоомын тохиргоог шалгаж байна…';
  if (!readiness.ready) {
    return readiness.message || readiness.error || 'Доорх алхмуудыг дуусгаад «Шалгах» дарна уу.';
  }
  return null;
}

// The experience the order would be placed on: the buyer's pick, or the only
// one there is.
function selectedUniverseId() {
  if (state.authorizedUniverseIds.length === 1) return state.authorizedUniverseIds[0];
  return $('gamepass-universe').value || '';
}

function renderStep(id, done, status) {
  const step = $(id);
  step.dataset.done = String(done);
  step.querySelector('[data-status]').textContent = done ? '' : status;
}

// Draws the checklist for the selected experience. Hidden whenever there is
// nothing to set up: another route, no experience, or no choice made yet.
function renderSetup() {
  const panel = $('gamepass-setup');
  const universeId = selectedUniverseId();
  const readiness = state.experienceReadiness[universeId];
  // Only shown when there is something to fix: the experience is known to be
  // private, or the check itself failed. A buyer whose game is already
  // public — or whose check is still in flight — is not told about it.
  const needsAttention = Boolean(readiness) && (Boolean(readiness.error) || !readiness.ready);
  const show = state.method === 'gamepass' && !state.gamepassDisabled
    && Boolean(universeId) && needsAttention;
  panel.hidden = !show;
  if (!show) return;

  const age = `${readiness?.requiredAge || state.requiredAge}+`;
  $('gamepass-setup-age').textContent = age;
  panel.querySelectorAll('[data-required-age]').forEach((node) => { node.textContent = age; });
  $('gamepass-setup-link').href =
    `https://create.roblox.com/dashboard/creations/experiences/${encodeURIComponent(universeId)}/overview`;

  // Offered while the experience is still private.
  $('gamepass-make-public').hidden = !readiness || Boolean(readiness.error) || readiness.isPublic;

  if (!readiness || readiness.error) {
    renderStep('setup-step-public', false, '');
    renderStep('setup-step-age', false, '');
    return;
  }
  renderStep('setup-step-public', readiness.isPublic, 'Тоглоом одоогоор Private байна.');
  // A pass is only buyable from the Store tab of a 16+ experience.
  renderStep(
    'setup-step-age',
    Boolean(readiness.ageOk),
    readiness.rated
      ? `Одоогийн үнэлгээ ${readiness.minimumAge}+. Creator Dashboard → Maturity & Compliance асуулгыг шинэчилнэ үү.`
      : 'Насны үнэлгээ хийгдээгүй. Creator Dashboard → Maturity & Compliance асуулгыг бөглөнө үү.'
  );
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
    state.requiredAge = data.requiredAge || state.requiredAge;
    (data.experiences || []).forEach((experience) => {
      state.experienceReadiness[String(experience.universeId)] = experience;
    });
    if (announce) {
      const readiness = state.experienceReadiness[selectedUniverseId()];
      // The setup panel hides itself once the game is ready, so the good
      // news goes under the order button instead of inside the vanished panel.
      if (readiness?.ready) showResult($('create-result'), 'Бэлэн боллоо. Одоо захиалга үүсгэж болно.');
      else if (readiness) showResult(result, readiness.message || readiness.error, true);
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
    && (state.gamepassDisabled || !state.authorizedUniverseIds.length);
  notice.hidden = !universeBlocked;
  if (universeBlocked) notice.textContent = blocked;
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

// Шууд is closed to new accounts: it opens 14 days after this account's first
// delivered order on our site.
function newUserGroupText(group) {
  const days = group.requiredDays || 14;
  return group.hasPurchase
    ? `Шууд цэнэглэлт ${group.purchaseDaysRemaining} хоногийн дараа нээгдэнэ (анхны худалдан авалтаас хойш ${days} хоног).`
    : `Шинэ хэрэглэгчид боломжгүй. Энэ аккаунтаар манай сайтаас Robux худалдан авснаас хойш ${days} хоногийн дараа нээгдэнэ.`;
}

// Шууд: the countdown, or the join link for someone not yet in the group.
function renderGroupFields(group) {
  const card = document.querySelector('#method-picker [data-method="group"]');
  card.hidden = !group?.visible;
  if (!group?.visible) return;

  const note = card.querySelector('[data-method-note]');
  card.classList.toggle('is-locked', !group.eligible);
  card.setAttribute('aria-disabled', String(!group.eligible));
  const join = $('group-join-link');
  join.hidden = Boolean(group.newUser) || Boolean(group.isMember) || !group.groupUrl;
  if (group.groupUrl) join.href = group.groupUrl;

  if (group.newUser) {
    note.textContent = group.hasPurchase
      ? `🔒 ${group.purchaseDaysRemaining} хоногийн дараа нээгдэнэ`
      : '🔒 Шинэ хэрэглэгчид боломжгүй';
    $('group-status-text').textContent = newUserGroupText(group);
  } else if (group.eligible) {
    note.textContent = 'Группээр шууд орно';
    $('group-status-text').textContent = 'Таны аккаунт бэлэн. Төлбөр баталгаажмагц Robux шууд орно.';
  } else if (group.isMember) {
    note.textContent = `🔒 ${group.daysRemaining} хоног үлдсэн`;
    $('group-status-text').textContent =
      `Roblox-ын дүрмээр группд ${group.requiredDays} хоног болсны дараа нээгдэнэ. Үлдсэн: ${group.daysRemaining} хоног.`;
  } else {
    note.textContent = '🔒 Группд нэгдэх шаардлагатай';
    $('group-status-text').textContent =
      `Манай группд нэгдээд ${group.requiredDays || 14} хоногийн дараа Шууд цэнэглэлт нээгдэнэ.`;
  }
}

function renderRobuxSendFields(send) {
  const card = document.querySelector('#method-picker [data-method="robux_send"]');
  card.hidden = !send;
  if (!send) return;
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
  if (methods.group?.visible && methods.group.eligible) return 'group';
  if (methods.robuxSend?.available) return 'robux_send';
  if (methods.gamepass?.available || methods.gamepass?.universeIds?.length) return 'gamepass';
  return methods.robuxSend ? 'robux_send' : 'gamepass';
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
    document.querySelector('#method-picker [data-method="gamepass"]').hidden =
      Boolean(data.methods.gamepass?.disabled);
    renderGroupFields(data.methods.group);
    renderRobuxSendFields(data.methods.robuxSend);

    // Keep the buyer's own pick across refreshes if it still exists.
    const current = state.method;
    const stillShown = current
      && !document.querySelector(`#method-picker [data-method="${current}"]`)?.hidden;
    setMethod(stillShown ? current : defaultMethod(data.methods));

    if (data.methods.robuxSend?.available) checkRobuxSendFriend();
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
    // Greyed out for new accounts: not pickable, just says why.
    if (card.dataset.method === 'group' && state.methods?.group?.newUser) {
      showResult($('create-result'), newUserGroupText(state.methods.group), true);
      return;
    }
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

  // EXPERIMENT: let the server try the Private → Public switch via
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

  // Making the game Public happens on Creator Dashboard, in another tab. When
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

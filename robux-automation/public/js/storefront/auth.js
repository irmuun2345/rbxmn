// Connecting a Roblox account through the official OAuth flow, and letting
// go of it again.
//
// No password is ever asked for or handled here: the QR and the link both
// point at Roblox's own authorisation page, and this page only ever polls its
// own server for the outcome.

import { $, showResult } from '../common/dom.js';
import { request } from '../common/api.js';
import { initSignInButton, initQrSignIn, takeLoginFailure, LOGIN_FAILED_NOTE } from './oauth.js';
import { state } from './state.js';
import { updateGateVisibility } from './gates.js';
import { setAccountMenuOpen } from './account-menu.js';
import { setMethod, updateCreateButtonState, loadFulfillmentRoute } from './fulfilment.js';
import { loadProfile } from './profile.js';
import { checkPhoneStatus } from './phone.js';
import { refreshGiftQuote, resetGiftPanel } from './gift-cards.js';
import { loadOrders, resetOrders } from './orders.js';
import { loadReferral } from './referral.js';
import { resetOrderPanel } from './order.js';
import { selectTab } from './tabs.js';
import { rememberIntent } from './topup.js';

// Everything the page can only fetch once a session exists.
export function revealAuthenticated(username, universeIds = [], { land = true } = {}) {
  state.isAuthenticated = true;
  state.recipientId = null;
  state.username = username || '';
  // loadFulfillmentRoute re-states this from the server along with whether a
  // choice is even needed; this is just the earliest we know.
  state.authorizedUniverseIds = universeIds.map(String);
  $('auth-state').textContent = username || 'Холбогдсон';
  $('auth-state').className = 'badge badge-active login-state';
  $('account-name').textContent = username || 'Аккаунт';
  $('workspace-greeting').textContent = username ? `Сайн уу, ${username}` : 'Тавтай морил';

  updateCreateButtonState();
  updateGateVisibility();

  loadFulfillmentRoute({ firstRun: land });
  loadProfile();
  checkPhoneStatus();
  loadReferral();
  // Orders and gift cards are one list now, so this is both of them.
  loadOrders();
  // The gift quote reads the level discount loadProfile is fetching; this is
  // the first draw, and refreshGiftQuote runs again on every keystroke.
  refreshGiftQuote();

  // The landing page just vanished from under the buyer; put them at the top
  // of what replaced it rather than wherever the page happened to reflow to.
  // Skipped when the session was merely restored on load: nothing moved, and
  // a #tab in the URL is the visitor's own choice of where to be.
  if (land) {
    selectTab('buy');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

// A session cookie outlives the page that created it, so a visitor who has
// signed in before should not be shown the sales pitch and asked to do it
// again. /profile is the cheapest endpoint that requires a session: if it
// answers, there is one, and its body already carries the username.
//
// A 401 is the normal answer for everyone else and means exactly what the
// page already shows, so it is swallowed rather than surfaced.
export async function restoreSession() {
  try {
    const data = await request('/profile');
    revealAuthenticated(data.user.username, [], { land: false });
  } catch (error) {
    // Not signed in. Orders placed by username live on the front page, so that
    // is where «Миний захиалга» leads; anyone else gets the sign-in sheet.
    if (error.data?.guest && window.location.hash === '#orders') {
      window.location.replace('/#my-orders');
      return new Promise(() => {});
    }
  }
}

const authNote = (message, isError = false) => showResult($('qr-result'), message, isError);
let qrSignIn = null;

// Same tab by default — back here to the tab the buyer was on — and a QR fold
// for someone at a computer. See oauth.js.
function initSignIn() {
  initSignInButton($('generate-qr-btn'), {
    next: () => `/app${window.location.hash || '#buy'}`,
    note: authNote
  });
  qrSignIn = initQrSignIn({
    fold: $('qr-fallback'),
    image: $('qr-image'),
    note: authNote,
    onAuthenticated(data) {
      if (state.isAuthenticated) return;
      authNote(`${data.username} аккаунт холбогдлоо.`);
      $('login').close();
      revealAuthenticated(data.username, data.authorizedUniverseIds || []);
    }
  });

  // Back from a Roblox approval that did not go through. app.js opens the
  // sign-in sheet for anyone without a session; this says why.
  if (takeLoginFailure()) authNote(LOGIN_FAILED_NOTE, true);
}

// For someone who cannot sign in: the front page takes orders by username, so
// carry the name there, with the amount if one was asked for on the way in.
function initGuestForm() {
  $('guest-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const username = $('guest-form-name').value.trim().replace(/^@/, '');
    rememberIntent({ kind: 'guest', username, value: state.customRobux || null });
    window.location.assign('/#checkout');
  });
}

function initLogout() {
  $('logout-btn').addEventListener('click', async () => {
    try {
      await request('/logout', { method: 'POST' }, 'Холболтыг салгаж чадсангүй.');

      state.isAuthenticated = false;
      state.phoneLinked = false;
      state.authorizedUniverseIds = [];
      // Any QR from before is spent; the sheet starts over clean.
      if (qrSignIn) qrSignIn.reset();

      resetOrderPanel();
      // The gift panel can be showing the previous account's payment
      // reference, which is the last thing the next person should see.
      resetGiftPanel();
      resetOrders();
      setAccountMenuOpen(false);
      updateGateVisibility();

      $('gamepass-universe').replaceChildren();
      $('gamepass-universe-field').hidden = true;
      // The previous account's experiences, and whether they were ready.
      state.authorizedUniverseIds = [];
      state.experienceReadiness = {};
      $('gamepass-setup').hidden = true;
      $('gamepass-setup-result').hidden = true;
      // Logged out, so there's no account to compute a route for.
      state.methods = null;
      state.robuxSendFriend = null;
      setMethod('gamepass');
      $('auth-state').textContent = 'Холбогдоогүй';
      $('auth-state').className = 'badge login-state';

      $('workspace-greeting').textContent = 'Тавтай морил';
      showResult($('qr-result'), 'Аккаунтын холболт саллаа.');
      $('login').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      showResult($('profile-result'), error.message, true);
    }
  });
}

export function initAuth() {
  initSignIn();
  initGuestForm();
  initLogout();
}

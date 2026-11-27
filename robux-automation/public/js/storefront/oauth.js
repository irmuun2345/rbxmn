// The Roblox sign-in handshake, shared by the public pages (shell.js) and the
// workspace (auth.js). Two ways in:
//
//  1. Same tab — the default, and the only one offered on a phone. The page
//     asks the server for an authorisation URL tied to this browser, then
//     navigates to Roblox; after approving, Roblox sends the same tab back to
//     our callback, which signs it in and redirects to `next`. No second tab,
//     no "close this window and go back", which is what broke sign-in inside
//     Facebook/Messenger's in-app browser and confused people on phones.
//
//  2. QR — for someone at a computer whose Roblox login lives on their phone.
//     The code is only created when the fold is opened, and this page polls
//     until the phone that scanned it has approved.
//
// No password is asked for or handled here: both point at Roblox's own
// authorisation page.

import { request } from '../common/api.js';

export const LOGIN_FAILED_NOTE = 'Нэвтрэлт амжилтгүй боллоо. Дахин оролдоно уу.';

/**
 * True once if the server sent this tab back with ?login=failed (a refused
 * or broken Roblox approval). Strips the marker so a reload or a shared link
 * does not show the error again.
 */
export function takeLoginFailure() {
  const url = new URL(window.location.href);
  if (url.searchParams.get('login') !== 'failed') return false;
  url.searchParams.delete('login');
  try {
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch {
    /* cosmetic only */
  }
  return true;
}

/**
 * Send this tab to Roblox; it comes back to `next` signed in.
 * Resolves only if it failed to leave (it throws in that case).
 */
export async function signInHere(next) {
  const params = new URLSearchParams({ mode: 'redirect', next });
  const data = await request(
    `/auth/qr?${params}`,
    undefined,
    'Нэвтрэх холбоос үүсгэж чадсангүй. Дахин оролдоно уу.'
  );
  window.location.assign(data.authorizationUrl);
}

/**
 * Wire the "scan with your phone" fold.
 *
 * @param {object} opts
 * @param {HTMLDetailsElement} opts.fold
 * @param {HTMLImageElement} opts.image
 * @param {(message: string, isError?: boolean) => void} opts.note
 * @param {(data: object) => void} opts.onAuthenticated
 * @returns {{ reset(): void }}
 */
export function initQrSignIn({ fold, image, note, onAuthenticated }) {
  const qr = { id: null, timer: null };

  function reset() {
    clearTimeout(qr.timer);
    qr.id = null;
    image.hidden = true;
    image.removeAttribute('src');
    fold.open = false;
  }

  async function poll(id) {
    if (qr.id !== id) return;
    try {
      const data = await request(
        `/auth/status/${encodeURIComponent(id)}`,
        undefined,
        'Аккаунтын төлөв шалгаж чадсангүй.'
      );
      if (qr.id !== id) return;
      if (data.status === 'authenticated') {
        qr.id = null;
        onAuthenticated(data);
      } else if (data.status === 'pending' || data.status === 'processing') {
        qr.timer = setTimeout(() => poll(id), 2000);
      } else {
        reset();
        note(data.error || 'Баталгаажуулалт дууссангүй. Дахин оролдоно уу.', true);
      }
    } catch (error) {
      // Expired or spent: drop it, so opening the fold again makes a new one.
      reset();
      note(error.message, true);
    }
  }

  async function generate() {
    try {
      const data = await request('/auth/qr', undefined, 'QR код үүсгэж чадсангүй. Дахин оролдоно уу.');
      clearTimeout(qr.timer);
      qr.id = data.sessionId;
      // A property, not interpolated markup: nothing to escape. Built by our
      // own server.
      image.src = data.qrCode;
      image.hidden = false;
      note('QR код 10 минут хүчинтэй. Утсан дээрээ зөвшөөрөхийг хүлээж байна…');
      poll(data.sessionId);
    } catch (error) {
      fold.open = false;
      note(error.message, true);
    }
  }

  fold.addEventListener('toggle', () => {
    if (fold.open && !qr.id) generate();
  });

  // Background tabs get their timers throttled; check as soon as this one is
  // looked at again.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !qr.id) return;
    clearTimeout(qr.timer);
    poll(qr.id);
  });

  return { reset };
}

/**
 * The same-tab button. Handles its own busy state, including coming back to
 * it with the browser's Back button from Roblox (bfcache restores the page
 * exactly as it was left — mid-"loading").
 */
export function initSignInButton(button, { next, note }) {
  const label = button.textContent;

  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = 'Roblox руу шилжиж байна…';
    try {
      await signInHere(typeof next === 'function' ? next() : next);
    } catch (error) {
      button.disabled = false;
      button.textContent = label;
      note(error.message, true);
    }
  });

  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    button.disabled = false;
    button.textContent = label;
  });
}

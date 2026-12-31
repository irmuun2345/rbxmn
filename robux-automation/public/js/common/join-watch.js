// Joining our Roblox group happens on roblox.com, in its own window.
//
// Roblox cuts every link between its page and the one that opened it, so we
// cannot close that window or be told when Join is pressed. We ask our own
// server instead, and carry on here the moment the buyer is a member.

import { request } from './api.js';

const EVERY_MS = 4000;
const TRIES = 45; // three minutes

/** A small window beside ours on a computer; a normal tab on a phone. */
export function openGroupWindow(url) {
  const width = Math.min(960, window.screen.availWidth - 80);
  const height = Math.min(760, window.screen.availHeight - 80);
  const left = window.screen.availWidth - width - 20;
  window.open(url, '_blank', `popup,width=${width},height=${height},left=${left},top=40,noopener,noreferrer`);
}

/**
 * Calls `onJoined` once, `onStop` if the wait ends without it. Returns a cancel.
 * `path` answers whether the buyer is a member yet.
 */
export function watchForJoin(onJoined, onStop = () => {}, path = '/group/membership') {
  let tries = 0;
  let timer = null;
  let cancelled = false;

  const check = async () => {
    tries += 1;
    const joined = await request(path).then((data) => data.isMember === true, () => false);
    if (cancelled) return;
    if (joined) {
      flagTab('✓ Группд нэгдлээ — rbx.mn');
      onJoined();
    } else if (tries >= TRIES) onStop();
    else timer = setTimeout(check, EVERY_MS);
  };

  timer = setTimeout(check, EVERY_MS);
  return () => { cancelled = true; clearTimeout(timer); };
}

// The buyer may still be looking at Roblox: say it in our tab's title.
function flagTab(text) {
  if (document.hasFocus()) return;
  const title = document.title;
  document.title = text;
  window.addEventListener('focus', () => { document.title = title; }, { once: true });
}

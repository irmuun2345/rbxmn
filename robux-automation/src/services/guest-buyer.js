// Buying without signing in with Roblox.
//
// Roblox lets nobody under 13 authorise an outside app, so those players can
// never sign in here. They type their username instead. If the group may pay
// that account it is delivered automatically; otherwise an admin does it.
//
// A typed name proves nothing, so a guest never becomes the account behind it:
// they get a `users` row of their own per account they name (roblox_id empty,
// the account in guest_roblox_id) and reach only the orders placed from their
// own browser. What ties a row to a browser is guest_owner, the key below; the
// recipient of an order is fixed by the row it hangs on and never changes.
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const axios = require('axios');

const TIMEOUT_MS = 8000;
const NAME = /^[A-Za-z0-9_]{3,20}$/;
const MAX_RECIPIENTS = 10;

// The `users` row a new order goes on: the signed-in account's, or the guest's
// that routes/guest.js put on the request.
const buyerId = (req) => req.session?.userId || req.guest?.id || null;
const isGuest = (req) => !req.session?.userId && Boolean(req.guest);

// Made from the session id, so two tabs starting at once arrive at the same
// key, then kept in the session, so signing in (which changes the id) does not
// lose the orders.
function startOwnerKey(req) {
  req.session.guestKey ||= crypto.createHash('sha256').update('guest:' + req.sessionID).digest('hex');
  return req.session.guestKey;
}

const mayHaveOrders = (req) => Boolean(req.session?.guestKey || req.session?.guest);

/** This browser's key, or null if it has never ordered by username. */
async function ownerKey(dbHelpers, req) {
  // Sessions from before there was a key held their one guest themselves.
  if (req.session?.guest) {
    await promisify(dbHelpers.adoptGuestUser)(req.session.guest.id, startOwnerKey(req));
    delete req.session.guest;
  }
  return req.session?.guestKey || null;
}

/**
 * Who `order` belongs to, if that is whoever sent this request; else null.
 * recipientId is what the page must send back to show it still means them.
 */
async function buyerOf(dbHelpers, req, order) {
  const { userId, username } = req.session || {};
  if (userId && order.user_id === userId) return { guest: false, recipientId: String(userId), username };
  const key = await ownerKey(dbHelpers, req);
  if (!key) return null;
  const row = await promisify(dbHelpers.getUserById)(order.user_id);
  return row?.guest_owner === key
    ? { guest: true, recipientId: String(row.guest_roblox_id), username: row.guest_username }
    : null;
}

/** Remembers an account whose name was looked up here, so it can be ordered for. */
function confirmRecipient(req, { robloxId, username }) {
  startOwnerKey(req);
  const rest = (req.session.guestRecipients || []).filter((each) => each.robloxId !== robloxId);
  req.session.guestRecipients = [{ robloxId, username }, ...rest].slice(0, MAX_RECIPIENTS);
}
const confirmedRecipient = (req, robloxId) =>
  (req.session.guestRecipients || []).find((each) => each.robloxId === String(robloxId)) || null;

function cleanName(text) {
  const name = String(text ?? '').trim().replace(/^@/, '');
  return NAME.test(name) ? name : null;
}

/** The Roblox account with this username, or null. Throws if Roblox is silent. */
async function findRecipient(name) {
  const { data } = await axios.post('https://users.roblox.com/v1/usernames/users',
    { usernames: [name], excludeBannedUsers: true }, { timeout: TIMEOUT_MS });
  if (!Array.isArray(data?.data)) throw new Error('Unexpected answer from Roblox');
  const [found] = data.data;
  if (!found) return null;
  return { robloxId: String(found.id), username: String(found.name), displayName: String(found.displayName || found.name) };
}

/** Their picture, so a mistyped name is noticed before paying. Never required. */
async function headshot(robloxId) {
  try {
    const { data } = await axios.get('https://thumbnails.roblox.com/v1/users/avatar-headshot', {
      params: { userIds: robloxId, size: '100x100', format: 'Png', isCircular: false }, timeout: 3000
    });
    const url = new URL(data?.data?.[0]?.imageUrl);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.rbxcdn.com')) return null;
    // Inlined: our pages load no images from other sites.
    const image = await axios.get(url.href, { responseType: 'arraybuffer', timeout: 3000, maxContentLength: 200000, maxRedirects: 0 });
    return `data:image/png;base64,${Buffer.from(image.data).toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * This browser's `users` row for that account, made the first time. '#' cannot
 * occur in a real Roblox username.
 */
async function guestFor(dbHelpers, req, { robloxId, username }) {
  await ownerKey(dbHelpers, req);
  const rowName = `${username}#${crypto.randomBytes(8).toString('hex')}`;
  const id = await promisify(dbHelpers.createGuestUser)(rowName, username, robloxId, startOwnerKey(req));
  return { id, robloxId, username };
}

module.exports = {
  buyerId, isGuest, mayHaveOrders, ownerKey, buyerOf, confirmRecipient, confirmedRecipient,
  cleanName, findRecipient, headshot, guestFor
};

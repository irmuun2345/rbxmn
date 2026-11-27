const axios = require('axios');
const RobloxGroup = require('./roblox-group');

// Robux Send: the seller bot (a Roblox Plus account) sends Robux straight to a
// buyer who is its friend on Roblox. It is the "emergency" route — no 7-day
// pending like a game pass, no 14-day group clock — but Roblox caps it hard:
//
//   - per transfer:   10–500 Robux
//   - per SENDER:     500/day and 1,000/month normally; 5,000/day and
//                     10,000/month for eligible accounts with 2SV
//
// The caps are on the bot, not the buyer, so the bot's budget is the scarce
// thing and every order reserves its share the moment it is created
// (sumRobuxSendSince in the orders repository). On top of that each buyer has
// their own monthly allowance so a few people cannot drain the bot.
//
// All four numbers are settings with the defaults below, editable from the
// admin dashboard, because Roblox has already changed these once and says it
// may again.
//
// What is NOT here yet: the send itself. Roblox documents no web API for it
// (the official Robux Transfers API only runs inside a live experience), so
// for now a paid order waits in the admin queue and an admin sends it from the
// bot by hand. sendRobux() is the seam where the automated call goes once the
// roblox.com request has been captured.

const FRIENDS_URL = 'https://friends.roblox.com/v1/users';
const REQUEST_TIMEOUT_MS = 15000;
const DAY_MS = 24 * 60 * 60 * 1000;

const SETTINGS = {
  maxPerOrder: { key: 'robux_send_max_per_order', fallback: 500 },
  buyerMonthlyCap: { key: 'robux_send_buyer_monthly_cap', fallback: 1000 },
  botDailyCap: { key: 'robux_send_bot_daily_cap', fallback: 5000 },
  botMonthlyCap: { key: 'robux_send_bot_monthly_cap', fallback: 10000 }
};

function promisify(dbHelpers, method, ...args) {
  return new Promise((resolve, reject) => {
    dbHelpers[method](...args, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

async function readNumberSetting(dbHelpers, { key, fallback }) {
  const row = await promisify(dbHelpers, 'getSetting', key);
  const value = Number(row?.value);
  return Number.isFinite(value) && value >= 0 && row?.value !== '' && row?.value !== null && row?.value !== undefined
    ? Math.floor(value)
    : fallback;
}

async function getLimits(dbHelpers) {
  const entries = await Promise.all(
    Object.entries(SETTINGS).map(async ([name, setting]) => [name, await readNumberSetting(dbHelpers, setting)])
  );
  return Object.fromEntries(entries);
}

async function setLimits(dbHelpers, values) {
  for (const [name, setting] of Object.entries(SETTINGS)) {
    if (values[name] === undefined) continue;
    const value = Number(values[name]);
    if (!Number.isInteger(value) || value < 0 || value > 1000000) {
      throw Object.assign(new Error(`${name} буруу утгатай байна.`), { code: 'INVALID_LIMIT' });
    }
    await promisify(dbHelpers, 'setSetting', setting.key, String(value));
  }
  return getLimits(dbHelpers);
}

/**
 * How much more can be sent right now.
 *
 * `available` is the largest single order this buyer can place: the smallest
 * of the per-order cap, their own monthly allowance, and the bot's remaining
 * daily and monthly budget. Windows are rolling (24h / 30d), which errs on
 * the safe side whichever way Roblox counts its month.
 */
async function getUsage(dbHelpers, userId) {
  const limits = await getLimits(dbHelpers);
  const now = Date.now();
  const dayAgo = new Date(now - DAY_MS).toISOString();
  const monthAgo = new Date(now - 30 * DAY_MS).toISOString();

  const [buyerMonth, botDay, botMonth] = await Promise.all([
    userId ? promisify(dbHelpers, 'sumRobuxSendSince', userId, monthAgo) : Promise.resolve(0),
    promisify(dbHelpers, 'sumRobuxSendSince', null, dayAgo),
    promisify(dbHelpers, 'sumRobuxSendSince', null, monthAgo)
  ]);

  const buyerRemaining = Math.max(0, limits.buyerMonthlyCap - buyerMonth);
  const botRemainingToday = Math.max(0, limits.botDailyCap - botDay);
  const botRemainingMonth = Math.max(0, limits.botMonthlyCap - botMonth);

  return {
    limits,
    buyerRemaining,
    botRemainingToday,
    botRemainingMonth,
    available: Math.min(limits.maxPerOrder, buyerRemaining, botRemainingToday, botRemainingMonth)
  };
}

/**
 * Why `robux` cannot be sent to this buyer right now, or null if it can.
 * Messages are buyer-facing.
 */
function refusalFor(robux, usage) {
  if (robux > usage.limits.maxPerOrder) {
    return `Robux Send-ээр нэг удаад ${usage.limits.maxPerOrder} Robux хүртэл авах боломжтой.`;
  }
  if (robux > usage.buyerRemaining) {
    return usage.buyerRemaining > 0
      ? `Энэ сард Robux Send-ээр дахиад ${usage.buyerRemaining} Robux авах боломжтой.`
      : 'Энэ сарын Robux Send-ийн хязгаар тань дууссан байна. Өөр аргаар захиална уу.';
  }
  if (robux > usage.botRemainingToday || robux > usage.botRemainingMonth) {
    return 'Robux Send өнөөдөр түр дүүрсэн байна. Маргааш дахин оролдох эсвэл өөр аргаар захиална уу.';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Friendship with the bot
// ---------------------------------------------------------------------------

function cookieHeader(cookie) {
  return { Cookie: `.ROBLOSECURITY=${cookie}` };
}

function botProfileUrl(bot) {
  return bot?.roblox_id ? `https://www.roblox.com/users/${encodeURIComponent(bot.roblox_id)}/profile` : null;
}

/**
 * Is the buyer friends with the bot? If the buyer has sent the bot a friend
 * request, the bot accepts it here — that is the whole setup step, and
 * nobody should have to wait for an admin to click "accept".
 *
 * Returns 'friends' | 'not_friends'. Throws on Roblox/network failure, which
 * callers treat as "cannot confirm" (fail closed).
 */
async function ensureFriendship(bot, buyerRobloxId) {
  if (!bot?.cookie || !bot?.roblox_id) {
    throw Object.assign(new Error('Bot аккаунт тохируулагдаагүй байна.'), { code: 'BOT_NOT_CONFIGURED' });
  }
  const buyerId = String(buyerRobloxId || '');
  if (!/^\d+$/.test(buyerId)) {
    throw Object.assign(new Error('Roblox аккаунт буруу байна.'), { code: 'INVALID_BUYER' });
  }

  const response = await axios.get(
    `${FRIENDS_URL}/${encodeURIComponent(bot.roblox_id)}/friends/statuses`,
    { params: { userIds: buyerId }, headers: cookieHeader(bot.cookie), timeout: REQUEST_TIMEOUT_MS }
  );
  const row = (response.data?.data || []).find((entry) => String(entry.id) === buyerId);
  const status = String(row?.status || '');

  if (status === 'Friends') return 'friends';

  if (status === 'RequestReceived') {
    // The buyer asked; the bot says yes.
    await RobloxGroup.withCsrf(
      bot.cookie,
      (token, challengeHeaders) => axios.post(
        `${FRIENDS_URL}/${encodeURIComponent(buyerId)}/accept-friend-request`,
        {},
        {
          headers: { ...cookieHeader(bot.cookie), 'X-CSRF-TOKEN': token, ...challengeHeaders },
          timeout: REQUEST_TIMEOUT_MS
        }
      ),
      { totpSecret: bot.totp_secret }
    );
    return 'friends';
  }

  return 'not_friends';
}

// ---------------------------------------------------------------------------
// The send (Phase 2)
// ---------------------------------------------------------------------------

/**
 * Sends Robux from the bot to the buyer. Not automated yet — see the header
 * comment. Throws NOT_AUTOMATED so callers fall back to the admin queue.
 */
async function sendRobux() {
  throw Object.assign(
    new Error('Robux Send автоматжаагүй байна. Bot-оос гараар илгээнэ үү.'),
    { code: 'NOT_AUTOMATED', preflight: true }
  );
}

module.exports = {
  SETTINGS,
  getLimits,
  setLimits,
  getUsage,
  refusalFor,
  ensureFriendship,
  botProfileUrl,
  sendRobux
};

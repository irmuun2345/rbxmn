const RobloxGroup = require('./roblox-group');

// How much Robux the group can still promise to VIP buyers: its balance, less
// what is paid for but not sent yet. Read-only — nothing here moves Robux.

const FUNDS_TTL_MS = 30 * 1000;
const fundsCache = new Map();

const call = (dbHelpers, name) => new Promise((resolve, reject) => {
  dbHelpers[name]((error, result) => (error ? reject(error) : resolve(result)));
});

async function readFunds(dbHelpers, groupId, fresh) {
  const cached = fundsCache.get(groupId);
  if (!fresh && cached && Date.now() - cached.at < FUNDS_TTL_MS) return cached.funds;
  let funds = null;
  try {
    const bot = await call(dbHelpers, 'getActiveSellerBot');
    if (bot?.cookie) funds = await RobloxGroup.getGroupFunds(groupId, bot.cookie);
  } catch (error) {
    console.warn(`Could not read group ${groupId} balance:`, error.message);
  }
  // A failed read is not remembered, so checking again can succeed.
  if (funds === null) fundsCache.delete(groupId);
  else fundsCache.set(groupId, { at: Date.now(), funds });
  return funds;
}

/**
 * The largest VIP order the group can cover right now, or null when that is
 * not known. Unknown never blocks a sale: the payout itself checks again, and
 * an order the group cannot cover waits rather than failing.
 *
 * @param {{ fresh?: boolean }} [options] fresh skips the 30-second cache; used
 *   right before taking money.
 */
async function vipCapacity(dbHelpers, groupId, { fresh = false } = {}) {
  const [funds, promised] = await Promise.all([
    readFunds(dbHelpers, groupId, fresh),
    call(dbHelpers, 'sumUnsentGroupRobux')
  ]);
  return funds === null ? null : Math.max(0, funds - promised);
}

/** After a payout, the remembered balance is wrong. */
const forgetFunds = (groupId) => fundsCache.delete(groupId);

/** Why `robux` cannot be sold as VIP, or null if it can. Buyer-facing. */
function overCapacityMessage(robux, capacity) {
  if (capacity === null || robux <= capacity) return null;
  const most = Math.floor(capacity / 100) * 100;
  return most >= 100
    ? `Шууд цэнэглэлтээр одоогоор ${most.toLocaleString('en-US')} Robux хүртэл авах боломжтой. Дүнгээ багасгах эсвэл дараа дахин оролдоно уу.`
    : 'Шууд цэнэглэлтийн Robux түр дууссан байна. Удахгүй нэмэгдэнэ, дараа дахин оролдоно уу.';
}

module.exports = { vipCapacity, overCapacityMessage, forgetFunds };

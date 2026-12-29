const RobloxGroup = require('./roblox-group');
const {
  DEFAULT_REQUIRED_DAYS, SOURCE, checkEligibility, lookupJoinDate, recordMembership
} = require('./group-eligibility');

// Where a buyer stands with VIP (the group payout), for showing and for
// deciding whether to sell it. Nothing here moves Robux.
//
// group-eligibility.js counts the days; this also asks Roblox whether it would
// let the group pay the account, because an old enough membership is not
// always enough. `status` is one of:
//
//   not_member — not in the group
//   waiting    — in the group, not for long enough yet
//   ready      — long enough, and Roblox did not object
//   ineligible — long enough, but Roblox says the account cannot be paid
//   unknown    — Roblox's two answers disagree about membership
//
// Roblox's answer wins over our day count: many buyers joined the group long
// before this site existed. Only if Roblox does not answer the payout question
// at all does the day count decide alone.

const DAY_MS = 24 * 60 * 60 * 1000;
const PAYOUT_TTL_MS = 60 * 1000;
const payoutCache = new Map();

const VIP_INELIGIBLE_MESSAGE =
  'Roblox таны аккаунтад группээс Robux шилжүүлэхийг зөвшөөрөхгүй байна '
  + '(Ineligible for the group payout). VIP цэнэглэлт боломжгүй тул өөр аргаар захиална уу.';

async function readPayoutStatus(dbHelpers, groupId, robloxId, { fresh = false } = {}) {
  const key = `${groupId}:${robloxId}`;
  const cached = payoutCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < PAYOUT_TTL_MS) return cached.status;

  let status = null;
  try {
    const bot = await new Promise((resolve, reject) => {
      dbHelpers.getActiveSellerBot((error, row) => (error ? reject(error) : resolve(row)));
    });
    if (bot?.cookie) status = await RobloxGroup.getPayoutEligibility(groupId, robloxId, bot.cookie);
  } catch (error) {
    console.warn('Could not look up the bot for the payout check:', error.message);
  }

  // Only settled answers are kept: a buyer who has just joined should not have
  // to wait out a cached "not in group".
  if (status === 'Eligible' || status === 'PayoutRestricted') {
    if (payoutCache.size > 5000) payoutCache.clear();
    payoutCache.set(key, { at: Date.now(), status });
  }
  return status;
}

const forgetPayoutStatus = (groupId, robloxId) => payoutCache.delete(`${groupId}:${robloxId}`);

async function checkVip(dbHelpers, user, groupId) {
  // Asked together: neither answer depends on the other.
  const [first, payout] = await Promise.all([
    checkEligibility(dbHelpers, user, groupId),
    readPayoutStatus(dbHelpers, groupId, user.roblox_id)
  ]);
  let clock = first;
  if (!clock.isMember) {
    // Forget Roblox's last answer: it was about a membership that has ended.
    forgetPayoutStatus(groupId, user.roblox_id);
    return { ...clock, status: 'not_member', unlocksAt: null, estimated: false };
  }

  const recheck = () => checkEligibility(dbHelpers, user, groupId, { refresh: false });

  if (payout === 'Eligible' && !clock.eligible && clock.source === SOURCE.OBSERVED) {
    // The stored date was only ever a guess, and Roblox has now said the wait
    // is over. Saved, so that delivery agrees with what the buyer was sold.
    const servedSince = new Date(Date.now() - DEFAULT_REQUIRED_DAYS * DAY_MS).toISOString();
    await new Promise((resolve, reject) => {
      dbHelpers.correctObservedJoinDate(
        user.id, groupId, servedSince, SOURCE.PAYOUT_CHECK,
        (error, result) => (error ? reject(error) : resolve(result))
      );
    });
    clock = await recheck();
  } else if (payout === 'PayoutRestricted' && clock.eligible) {
    // Either Roblox restricts this account, or they left and rejoined without
    // us noticing and the stored date belongs to an earlier membership. Only
    // the second has an end date, so look before calling it the first.
    const latest = await lookupJoinDate(dbHelpers, groupId, user.roblox_id);
    if (latest && new Date(latest.joinedAt) - new Date(clock.joinedAt) > DAY_MS) {
      await new Promise((resolve, reject) => {
        dbHelpers.deleteGroupMembership(user.id, groupId, (error) => (error ? reject(error) : resolve()));
      });
      await recordMembership(dbHelpers, user.id, user.roblox_id, groupId, latest.joinedAt, latest.source);
      clock = await recheck();
    }
  }

  if (payout === 'Eligible' && !clock.eligible) {
    clock = { ...clock, eligible: true, daysRemaining: 0, reason: null };
  }

  let status = clock.eligible ? 'ready' : 'waiting';
  if (clock.eligible && payout === 'PayoutRestricted') status = 'ineligible';
  if (clock.eligible && payout === 'NotInGroup') status = 'unknown';

  return {
    ...clock,
    status,
    eligible: status === 'ready',
    reason: status === 'ineligible' ? 'payout_restricted' : status === 'unknown' ? 'payout_unconfirmed' : clock.reason,
    unlocksAt: status === 'ineligible' || status === 'unknown'
      ? null
      : new Date(new Date(clock.joinedAt).getTime() + clock.requiredDays * DAY_MS).toISOString(),
    // A guessed join date can only be too late, so the real unlock is no later.
    estimated: clock.source === SOURCE.OBSERVED
  };
}

module.exports = { checkVip, readPayoutStatus, forgetPayoutStatus, VIP_INELIGIBLE_MESSAGE };

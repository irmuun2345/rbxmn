// Whether the group could pay the account a guest named, right now.
//
// The signed-in check (group-vip.js) keeps a membership clock per account and
// falls back to counting days. A guest has neither a sign-in nor a history, so
// this one reads Roblox only: it stores nothing, lets nobody into the group,
// and promises an automatic delivery only on Roblox's own "Eligible".
//
//   ready       — a member, Roblox says it can be paid, and the balance covers it
//   waiting     — a member with a known join date who is still inside the wait
//   restricted  — a member Roblox refuses to have paid
//   not_member  — not in the group
//   low_balance — could be paid, but not this much right now
//   unknown     — Roblox did not answer, or contradicts itself
//   off         — no group set up
//
// `reason` is for the admin and the logs. publicVip() is what a buyer may see.
const RobloxGroup = require('./roblox-group');
const { getRequiredDays, daysSince, lookupJoinDate, forgetJoinDate } = require('./group-eligibility');
const { readPayoutStatus, forgetPayoutStatus } = require('./group-vip');
const { vipCapacity } = require('./group-balance');

// A buyer is waiting on this, and Roblox can hang for much longer.
const DEADLINE_MS = 9000;

const readSetting = (dbHelpers, key) => new Promise((resolve, reject) => {
  dbHelpers.getSetting(key, (error, row) => (error ? reject(error) : resolve(row?.value || '')));
});

async function decide(dbHelpers, robloxId, { robux, fresh }) {
  const groupId = await readSetting(dbHelpers, 'group_id');
  if (!groupId) return { status: 'off', reason: 'group_not_configured' };

  const [isMember, payout, requiredDays] = await Promise.all([
    RobloxGroup.isGroupMember(groupId, robloxId),
    readPayoutStatus(dbHelpers, groupId, robloxId, { fresh }),
    getRequiredDays(dbHelpers)
  ]);

  if (!isMember) {
    // Whatever was remembered belonged to a membership that has ended.
    forgetPayoutStatus(groupId, robloxId);
    forgetJoinDate(groupId, robloxId);
    const now = payout === 'Eligible' && !fresh
      ? await readPayoutStatus(dbHelpers, groupId, robloxId, { fresh: true })
      : payout;
    return now === 'Eligible'
      ? { status: 'unknown', reason: 'answers_disagree', requiredDays }
      : { status: 'not_member', reason: 'not_a_member', requiredDays, groupUrl: `https://www.roblox.com/communities/${groupId}` };
  }
  if (payout === 'NotInGroup') return { status: 'unknown', reason: 'answers_disagree', requiredDays };

  if (payout === 'Eligible') {
    if (robux === null) return { status: 'ready', reason: null, requiredDays };
    const capacity = await vipCapacity(dbHelpers, groupId, { fresh });
    if (capacity === null) return { status: 'unknown', reason: 'balance_unknown', requiredDays };
    return robux <= capacity
      ? { status: 'ready', reason: null, requiredDays }
      : { status: 'low_balance', reason: 'balance_low', requiredDays };
  }

  // Not payable today. Only a real join date can say whether that will pass.
  const joined = await lookupJoinDate(dbHelpers, groupId, robloxId);
  const served = joined ? daysSince(joined.joinedAt) : null;
  if (served !== null && served < requiredDays) {
    return { status: 'waiting', reason: 'membership_too_new', requiredDays, daysRemaining: Math.ceil(requiredDays - served) };
  }
  return payout === 'PayoutRestricted'
    ? { status: 'restricted', reason: 'payout_restricted', requiredDays }
    : { status: 'unknown', reason: 'payout_unconfirmed', requiredDays };
}

/**
 * Never throws: no answer is `unknown`.
 *
 * @param {{ robux?: number|null, fresh?: boolean }} [options] robux is what
 *   would be sent, bonuses included; null skips the balance. fresh skips every
 *   short cache, for right before taking money and right before sending.
 */
async function checkRecipientVip(dbHelpers, robloxId, { robux = null, fresh = false, deadlineMs = DEADLINE_MS } = {}) {
  let timer;
  try {
    return await Promise.race([
      decide(dbHelpers, String(robloxId), { robux, fresh }),
      new Promise((resolve) => {
        timer = setTimeout(resolve, deadlineMs, { status: 'unknown', reason: 'timeout' });
      })
    ]);
  } catch (error) {
    console.warn('Could not check whether the group may pay a recipient:', error.response?.status || error.message);
    return { status: 'unknown', reason: 'lookup_failed' };
  } finally {
    clearTimeout(timer);
  }
}

const publicVip = ({ status, requiredDays, daysRemaining, groupUrl }) => ({
  status, ...(requiredDays !== undefined && { requiredDays }), ...(daysRemaining !== undefined && { daysRemaining }),
  ...(groupUrl && { groupUrl })
});

module.exports = { checkRecipientVip, publicVip };

const { decryptSecret } = require('./credentials');

const SETTINGS = [
  'group_id', 'group_membership_days', 'level_thresholds',
  'method_gamepass_enabled', 'method_robux_send_enabled', 'method_guest_manual_enabled',
  'robux_send_max_per_order', 'robux_send_buyer_monthly_cap',
  'robux_send_bot_daily_cap', 'robux_send_bot_monthly_cap'
];

/**
 * Loads what the checks need about a buyer in one database trip, and returns
 * `db`: the usual helpers, answering those reads from what was loaded. The
 * services take helpers as an argument, so none of them has to know.
 *
 * For the length of one request only — never keep it. Anything not loaded, and
 * every write, goes to the database as usual.
 */
async function loadBuyerContext(dbHelpers, userId) {
  const row = await new Promise((resolve, reject) => {
    dbHelpers.getBuyerSnapshot(userId, SETTINGS, (error, result) => (error ? reject(error) : resolve(result)));
  });
  const settings = row.settings || {};
  const same = (id) => String(id) === String(userId);

  const db = Object.create(dbHelpers);
  db.getSetting = (key, callback) => {
    if (!SETTINGS.includes(key)) return dbHelpers.getSetting(key, callback);
    callback(null, Object.hasOwn(settings, key) ? { value: settings[key] } : undefined);
  };
  db.getActiveSellerBot = (callback) => {
    let bot;
    try {
      bot = row.bot
        ? { ...row.bot, cookie: decryptSecret(row.bot.cookie), totp_secret: decryptSecret(row.bot.totp_secret) }
        : undefined;
    } catch (error) {
      return callback(error, null);
    }
    callback(null, bot);
  };
  db.getFirstCompletedOrderAt = (id, callback) => (
    same(id) ? callback(null, row.first_completed_at || null) : dbHelpers.getFirstCompletedOrderAt(id, callback)
  );
  db.sumUnsentGroupRobux = (callback) => callback(null, Number(row.unsent_group_robux || 0));
  // Good for the first read only: the checks may change this row, and then
  // read it back.
  let membershipRead = false;
  db.getGroupMembership = (id, groupId, callback) => {
    if (membershipRead || !same(id) || String(groupId) !== String(settings.group_id)) {
      return dbHelpers.getGroupMembership(id, groupId, callback);
    }
    membershipRead = true;
    callback(null, row.membership || undefined);
  };

  return { db, user: row.user_row, phone: row.phone, settings };
}

module.exports = { loadBuyerContext };

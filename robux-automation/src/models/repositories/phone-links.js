// Each Roblox account holds one phone number; a family may share the number
// between several accounts.
module.exports = (db) => ({
  // Plain INSERT (not OR REPLACE), so it fails on the user_id index if this
  // account already has a phone. Only an admin can unlink it.
  linkPhoneNumber: (phoneNumber, userId, callback) => {
    const sql = `INSERT INTO phone_links (phone_number, user_id) VALUES (?, ?)`;
    db.run(sql, [phoneNumber, userId], function(err) {
      if (err) {
        callback(err, null);
      } else {
        callback(null, { id: this.lastID, phoneNumber, userId });
      }
    });
  },

  // A guest gives a number with each order. The latest one is the one to call.
  saveGuestPhone: (phoneNumber, userId, callback) => {
    db.run(`INSERT INTO phone_links (phone_number, user_id) VALUES (?, ?)
      ON CONFLICT (user_id) DO UPDATE SET phone_number = EXCLUDED.phone_number`,
      [phoneNumber, userId], (err) => callback(err));
  },

  // The phone link for a specific user, if any — used to gate order/gift
  // card actions on "has this account linked a phone yet?".
  getPhoneLinkByUserId: (userId, callback) => {
    db.get(`SELECT * FROM phone_links WHERE user_id = ?`, [userId], (err, row) => {
      callback(err, err ? null : row);
    });
  },

  // Admin-only: every phone/Roblox-account pairing, for the support view.
  getAllPhoneLinks: (callback) => {
    const sql = `SELECT p.*, COALESCE(u.guest_username, u.username) AS username,
        COALESCE(u.roblox_id, u.guest_roblox_id) AS roblox_id FROM phone_links p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC`;
    db.all(sql, [], callback);
  },

  // Admin-only escape hatch for legitimate cases (lost phone, sold account).
  // Customers can never call this themselves.
  unlinkPhoneByUserId: (userId, callback) => {
    db.run(`DELETE FROM phone_links WHERE user_id = ?`, [userId], function(err) {
      callback(err, err ? null : { changes: this.changes });
    });
  },

  // ---------------------------------------------------------------------
  // Fixed Robux packages
  // ---------------------------------------------------------------------
});

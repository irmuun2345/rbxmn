// Administrator accounts and their credentials.
//
// Two roles: 'owner' and 'admin'. Both run the shop; only an owner can create
// or remove admin accounts. See schema/core.js.
module.exports = (db) => ({
  // The very first account is the owner — that is first-run setup — and every
  // one after it is a plain admin. Decided inside the INSERT so first-run
  // setup, the setup script and the owner's "add admin" form cannot disagree.
  createAdmin: (username, passwordHash, callback) => {
    const sql = `INSERT INTO admins (username, password_hash, role)
      VALUES (?, ?, CASE WHEN EXISTS (SELECT 1 FROM admins) THEN 'admin' ELSE 'owner' END)`;
    db.run(sql, [username, passwordHash], function(err) {
      if (err) {
        callback(err, null);
      } else {
        callback(null, { id: this.lastID, username });
      }
    });
  },

  // Get admin by username
  getAdminByUsername: (username, callback) => {
    const sql = `SELECT * FROM admins WHERE username = ?`;
    db.get(sql, [username], (err, row) => {
      if (err) {
        callback(err, null);
      } else {
        callback(null, row);
      }
    });
  },

  // Never selects password_hash: this feeds the per-request auth check and
  // the owner's account list.
  getAdminById: (id, callback) => {
    db.get(`SELECT id, username, role, created_at FROM admins WHERE id = ?`, [id], callback);
  },

  listAdmins: (callback) => {
    db.all(
      `SELECT id, username, role, created_at FROM admins
       ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, id`,
      [],
      callback
    );
  },

  getAdminCount: (callback) => {
    db.get(`SELECT COUNT(*) AS count FROM admins`, [], (err, row) => {
      callback(err, err ? null : Number(row.count));
    });
  },

  updateAdminPassword: (id, passwordHash, callback) => {
    db.run(`UPDATE admins SET password_hash = ? WHERE id = ?`, [passwordHash, id], function(err) {
      callback(err, err ? null : { changes: this.changes });
    });
  },

  // Removes a plain admin. An owner row is never deleted by this, whatever id
  // is passed. A bot account the admin connected is handed to `heirId` first —
  // seller_bots.admin_id is a foreign key, and losing the bot because the
  // person who set it up left would stop deliveries.
  deleteAdmin: (id, heirId, callback) => {
    db.run(
      `UPDATE seller_bots SET admin_id = ?
       WHERE admin_id = ? AND EXISTS (SELECT 1 FROM admins WHERE id = ? AND role <> 'owner')`,
      [heirId, id, id],
      (moveError) => {
        if (moveError) return callback(moveError);
        db.run(`DELETE FROM admins WHERE id = ? AND role <> 'owner'`, [id], function(err) {
          callback(err, err ? null : { changes: this.changes });
        });
      }
    );
  },
});

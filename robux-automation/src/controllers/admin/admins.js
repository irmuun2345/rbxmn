// Dashboard accounts, managed by the owner.
//
// An owner can create and remove plain admin accounts; nothing here can
// create, remove or demote an owner. The routes in front of these are behind
// requireOwner, which re-reads the role from the database on every request.
const bcrypt = require('bcrypt');
const { ACTIONS, recordAdminAction } = require('../../services/audit');

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
const MIN_PASSWORD = 12;

const call = (fn, ...args) => new Promise((resolve, reject) => {
  fn(...args, (error, result) => (error ? reject(error) : resolve(result)));
});

const shape = (row) => ({
  id: Number(row.id),
  username: row.username,
  role: row.role || 'admin',
  createdAt: row.created_at
});

module.exports = {
  async listAdminAccounts(req, res) {
    try {
      const rows = await call(this.dbHelpers.listAdmins);
      res.json({ success: true, admins: rows.map(shape), selfId: req.admin.id });
    } catch (error) {
      console.error('List admins error:', error);
      res.status(500).json({ success: false, error: 'Админуудын жагсаалт авч чадсангүй.' });
    }
  },

  async createAdminAccount(req, res) {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!USERNAME_PATTERN.test(username)) {
      return res.status(400).json({
        success: false,
        error: 'Нэр 3-32 тэмдэгт: латин үсэг, тоо, _ . - л байна.'
      });
    }
    if (password.length < MIN_PASSWORD) {
      return res.status(400).json({ success: false, error: `Нууц үг хамгийн багадаа ${MIN_PASSWORD} тэмдэгт байна.` });
    }

    try {
      const existing = await call(this.dbHelpers.getAdminByUsername, username);
      if (existing) {
        return res.status(409).json({ success: false, error: 'Ийм нэртэй админ бүртгэлтэй байна.' });
      }

      const passwordHash = await bcrypt.hash(password, 12);
      // createAdmin assigns 'admin' whenever any account exists, and the
      // owner calling this is one, so this can only ever make a plain admin.
      const created = await call(this.dbHelpers.createAdmin, username, passwordHash);

      await recordAdminAction(this.dbHelpers, req, ACTIONS.ADMIN_CREATED, {
        entityType: 'admin',
        entityId: created.id,
        details: { username }
      });

      res.json({ success: true, admin: { id: Number(created.id), username, role: 'admin' } });
    } catch (error) {
      // Two owners racing on the same name: the UNIQUE constraint answers.
      if (error && error.code === '23505') {
        return res.status(409).json({ success: false, error: 'Ийм нэртэй админ бүртгэлтэй байна.' });
      }
      console.error('Create admin error:', error);
      res.status(500).json({ success: false, error: 'Админ үүсгэж чадсангүй.' });
    }
  },

  async deleteAdminAccount(req, res) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ success: false, error: 'Буруу админ.' });
    }
    if (id === Number(req.admin.id)) {
      return res.status(400).json({ success: false, error: 'Өөрийн аккаунтаа устгах боломжгүй.' });
    }

    try {
      const target = await call(this.dbHelpers.getAdminById, id);
      if (!target) {
        return res.status(404).json({ success: false, error: 'Админ олдсонгүй.' });
      }
      if (target.role === 'owner') {
        return res.status(403).json({ success: false, error: 'Эзэмшигчийн аккаунтыг устгах боломжгүй.' });
      }

      const result = await call(this.dbHelpers.deleteAdmin, id, req.admin.id);
      if (!result.changes) {
        return res.status(404).json({ success: false, error: 'Админ олдсонгүй.' });
      }

      await recordAdminAction(this.dbHelpers, req, ACTIONS.ADMIN_DELETED, {
        entityType: 'admin',
        entityId: id,
        details: { username: target.username }
      });

      res.json({ success: true });
    } catch (error) {
      console.error('Delete admin error:', error);
      res.status(500).json({ success: false, error: 'Админ устгаж чадсангүй.' });
    }
  }
};

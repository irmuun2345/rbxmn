// Storefront configuration: what things cost, what is sold, and where the
// money is sent.

const robuxSend = require('../../services/robux-send');
const { ACTIONS, recordAdminAction } = require('../../services/audit');

module.exports = function registerAdminCatalogRoutes(app, { adminController }, { requireAdminAuth, dbHelpers }) {
  app.put('/admin/pricing', requireAdminAuth, adminController.updatePricing.bind(adminController));

  // Robux Send caps — see services/robux-send.js. Returned with current usage
  // so the admin can see how much of the bot's budget is left.
  app.get('/admin/robux-send-limits', requireAdminAuth, async (req, res) => {
    try {
      const usage = await robuxSend.getUsage(dbHelpers, null);
      res.json({
        success: true,
        limits: usage.limits,
        botRemainingToday: usage.botRemainingToday,
        botRemainingMonth: usage.botRemainingMonth
      });
    } catch (error) {
      console.error('Get Robux Send limits error:', error);
      res.status(500).json({ success: false, error: 'Robux Send хязгаарыг авч чадсангүй.' });
    }
  });

  app.put('/admin/robux-send-limits', requireAdminAuth, async (req, res) => {
    try {
      const body = req.body || {};
      const limits = await robuxSend.setLimits(dbHelpers, {
        maxPerOrder: body.maxPerOrder,
        buyerMonthlyCap: body.buyerMonthlyCap,
        botDailyCap: body.botDailyCap,
        botMonthlyCap: body.botMonthlyCap
      });
      await recordAdminAction(dbHelpers, req, ACTIONS.SETTING_UPDATED, {
        entityType: 'setting',
        entityId: null,
        details: { setting: 'robux_send_limits', limits }
      });
      res.json({ success: true, limits });
    } catch (error) {
      if (error.code === 'INVALID_LIMIT') {
        return res.status(400).json({ success: false, error: 'Хязгаар 0 эсвэл түүнээс их бүхэл тоо байх ёстой.' });
      }
      console.error('Update Robux Send limits error:', error);
      res.status(500).json({ success: false, error: 'Robux Send хязгаарыг хадгалж чадсангүй.' });
    }
  });

  // The bank accounts customers transfer payment into. Several, so a buyer can
  // pick one inside their own bank; the order they are listed in is the order
  // buyers see them, hence the reorder endpoint.
  app.get('/admin/bank-accounts', requireAdminAuth, adminController.listAllBankAccounts.bind(adminController));
  app.post('/admin/bank-accounts', requireAdminAuth, adminController.createBankAccount.bind(adminController));
  app.put('/admin/bank-accounts/order', requireAdminAuth, adminController.reorderBankAccounts.bind(adminController));
  app.put('/admin/bank-accounts/:id', requireAdminAuth, adminController.updateBankAccount.bind(adminController));
  app.delete('/admin/bank-accounts/:id', requireAdminAuth, adminController.deleteBankAccount.bind(adminController));

  // Loyalty level thresholds (based on lifetime Robux purchased).
  app.get('/admin/levels', requireAdminAuth, adminController.getLevels.bind(adminController));
  app.put('/admin/levels', requireAdminAuth, adminController.updateLevels.bind(adminController));

  // Time-boxed bonus events.
  app.get('/admin/events', requireAdminAuth, adminController.getEvents.bind(adminController));
  app.post('/admin/events', requireAdminAuth, adminController.createEvent.bind(adminController));
  app.delete('/admin/events/:id', requireAdminAuth, adminController.deleteEvent.bind(adminController));

  // Fixed Robux packages (amount, price, event discount).
  app.get('/admin/packages', requireAdminAuth, adminController.getPackages.bind(adminController));
  app.post('/admin/packages', requireAdminAuth, adminController.createPackage.bind(adminController));
  app.put('/admin/packages/:id', requireAdminAuth, adminController.updatePackage.bind(adminController));
  app.delete('/admin/packages/:id', requireAdminAuth, adminController.deletePackage.bind(adminController));
};

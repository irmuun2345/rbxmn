// Placing an order and paying for it.

const { noStore, writeLimiter, publicDataLimiter } = require('../middleware/anti-scraping');
const { requireAuth, requireBuyer } = require('./guards');
const { mayHaveOrders } = require('../services/guest-buyer');

// An OAuth login in another tab can change the session while a review is open.
// This assertion only narrows the authenticated buyer. It never chooses a user.
function sameRecipient(req, res, next) {
  if (String(req.body?.recipientId) !== String(req.session.userId)) {
    return res.status(409).json({ success:false, reason:'account_changed',
      error:'Аккаунт өөрчлөгдсөн байна. Хуудсаа шинэчлээд хүлээн авагчаа дахин шалгана уу.' });
  }
  next();
}

module.exports = function registerOrderRoutes(app, controllers) {
  const { gamepassController, transactionController, paymentController } = controllers;

  // Two delivery routes, one per fulfilment method. Which one a buyer may use
  // is decided by /order/eligibility, and re-checked server-side here.
  app.post('/create-fruit-order', writeLimiter, requireAuth, sameRecipient, gamepassController.createFruitOrder.bind(gamepassController));
  app.post('/create-gamepass', writeLimiter, requireAuth, sameRecipient, gamepassController.createGamePass.bind(gamepassController));
  // The pass is made and shown to the bot before the payment window opens.
  app.post('/gamepass/prepare', writeLimiter, requireAuth, noStore, sameRecipient, gamepassController.prepareGamePass.bind(gamepassController));
  // Is the buyer's experience public and rated high enough to carry a pass?
  // Read-only and per-session, but each call reaches Roblox, so it is limited.
  // publicDataLimiter rather than writeLimiter: that bucket is shared with
  // order creation, and a buyer re-checking their setup must not spend it.
  app.get('/gamepass/readiness', publicDataLimiter, requireAuth, noStore, gamepassController.getExperienceReadiness.bind(gamepassController));
  // The guide's Continue button: can they go on, and if not, what is missing?
  app.post('/gamepass/check', publicDataLimiter, requireAuth, noStore, gamepassController.checkSetup.bind(gamepassController));
  // EXPERIMENT: flip the buyer's rated experience to Public via universe:write.
  app.post('/gamepass/make-public', writeLimiter, requireAuth, gamepassController.makeExperiencePublic.bind(gamepassController));
  app.post('/create-group-order', writeLimiter, requireAuth, sameRecipient, gamepassController.createGroupOrder.bind(gamepassController));
  // "Pay now, an admin sets it up": for a buyer whose game or pass is not ready.
  app.post('/create-manual-order', writeLimiter, requireAuth, sameRecipient, gamepassController.createManualOrder.bind(gamepassController));
  // Robux Send: the bot sends Robux to a buyer who has friended it.
  app.post('/create-robux-send-order', writeLimiter, requireAuth, sameRecipient, gamepassController.createRobuxSendOrder.bind(gamepassController));
  // Limits and the live friend check. publicDataLimiter, not writeLimiter, for
  // the same reason as /gamepass/readiness: re-checking must not spend the
  // order-creation bucket.
  app.get('/robux-send/status', publicDataLimiter, requireAuth, noStore, gamepassController.getRobuxSendStatus.bind(gamepassController));

  app.get('/gamepasses', requireAuth, gamepassController.getUserGamePasses.bind(gamepassController));
  app.get('/transactions', requireAuth, transactionController.getUserTransactions.bind(transactionController));

  // Keep the old URL for cached clients. Provider choice is server-side.
  app.post(
    ['/orders/:id/checkout', '/orders/:id/bonum-invoice'],
    writeLimiter,
    requireBuyer,
    noStore,
    // Orders placed by username each have a recipient of their own, which the
    // controller compares.
    (req, res, next) => (mayHaveOrders(req) ? next() : sameRecipient(req, res, next)),
    (req, res, next) => req.body?.confirmed === true ? next() :
      res.status(409).json({success:false, error:'Хүлээн авах аккаунт болон хугацааг баталгаажуулна уу.'}),
    paymentController.createOrderInvoice.bind(paymentController)
  );
};

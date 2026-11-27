// Placing an order and paying for it.

const { noStore, writeLimiter, publicDataLimiter } = require('../middleware/anti-scraping');
const { requireAuth } = require('./guards');

module.exports = function registerOrderRoutes(app, controllers) {
  const { gamepassController, transactionController, paymentController } = controllers;

  // Two delivery routes, one per fulfilment method. Which one a buyer may use
  // is decided by /order/eligibility, and re-checked server-side here.
  app.post('/create-gamepass', writeLimiter, requireAuth, gamepassController.createGamePass.bind(gamepassController));
  // Is the buyer's experience public and rated high enough to carry a pass?
  // Read-only and per-session, but each call reaches Roblox, so it is limited.
  // publicDataLimiter rather than writeLimiter: that bucket is shared with
  // order creation, and a buyer re-checking their setup must not spend it.
  app.get('/gamepass/readiness', publicDataLimiter, requireAuth, noStore, gamepassController.getExperienceReadiness.bind(gamepassController));
  // EXPERIMENT: flip the buyer's rated experience to Public via universe:write.
  app.post('/gamepass/make-public', writeLimiter, requireAuth, gamepassController.makeExperiencePublic.bind(gamepassController));
  app.post('/create-group-order', writeLimiter, requireAuth, gamepassController.createGroupOrder.bind(gamepassController));
  // Legacy: delivered by hand after the buyer messages us on Messenger. The
  // storefront no longer offers it (Messenger is now the help link), but the
  // endpoint stays so nothing that still calls it breaks.
  app.post('/create-manual-order', writeLimiter, requireAuth, gamepassController.createManualOrder.bind(gamepassController));
  // Robux Send: the bot sends Robux to a buyer who has friended it.
  app.post('/create-robux-send-order', writeLimiter, requireAuth, gamepassController.createRobuxSendOrder.bind(gamepassController));
  // Limits and the live friend check. publicDataLimiter, not writeLimiter, for
  // the same reason as /gamepass/readiness: re-checking must not spend the
  // order-creation bucket.
  app.get('/robux-send/status', publicDataLimiter, requireAuth, noStore, gamepassController.getRobuxSendStatus.bind(gamepassController));

  app.get('/gamepasses', requireAuth, gamepassController.getUserGamePasses.bind(gamepassController));
  app.get('/transactions', requireAuth, transactionController.getUserTransactions.bind(transactionController));

  // Bonum hosted checkout — the only way to pay. Returns a link the browser
  // is sent to; payment is confirmed by Bonum's signed webhook. (Bank
  // transfer with an uploaded receipt, and QPay, were removed.)
  app.post(
    '/orders/:id/bonum-invoice',
    writeLimiter,
    requireAuth,
    noStore,
    paymentController.createBonumOrderInvoice.bind(paymentController)
  );
};

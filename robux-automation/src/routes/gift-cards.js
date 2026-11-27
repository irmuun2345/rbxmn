// Buying a gift card, and redeeming one.

const { codeLimiter, writeLimiter } = require('../middleware/anti-scraping');
const { requireAuth } = require('./guards');

module.exports = function registerGiftCardRoutes(app, { giftCardController, paymentController }) {
  // Bonum hosted checkout for a gift card — the only way to pay for one.
  app.post(
    '/gift-cards/:id/bonum-invoice',
    writeLimiter,
    requireAuth,
    paymentController.createBonumGiftCardInvoice.bind(paymentController)
  );

  app.post('/create-gift-card', writeLimiter, requireAuth, giftCardController.create.bind(giftCardController));
  app.get('/gift-cards/mine', requireAuth, giftCardController.mine.bind(giftCardController));

  // Redemption takes a code, so it's the one endpoint here that can be
  // brute-forced. It gets the code limiter's tighter window, not the write
  // one.
  app.post('/gift-cards/redeem', codeLimiter, requireAuth, giftCardController.redeem.bind(giftCardController));
};

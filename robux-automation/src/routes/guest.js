// Ordering with only a Roblox username. See services/guest-buyer.js.
const { promisify } = require('node:util');
const { noStore, writeLimiter, publicDataLimiter, requireBrowserContext } = require('../middleware/anti-scraping');
const guests = require('../services/guest-buyer');
const { checkRecipientVip, publicVip } = require('../services/recipient-vip');
const { contactUrl, MESSENGER_NOT_CONFIGURED_MESSAGE } = require('../services/manual-route');
const { ORDER_STATUS, OPEN_FOR_BUYER } = require('../services/order-status');
const { getRequiredDays } = require('../services/group-eligibility');
const RobloxGroup = require('../services/roblox-group');
const { isMethodEnabled, MANUAL_DISABLED_MESSAGE } = require('../services/delivery-methods');
const orders = require('../services/orders');
const { cleanPhone, PHONE_MESSAGE } = require('../controllers/phone-controller');

const refuse = (res, status, error, reason) => res.status(status).json({ success: false, error, ...(reason && { reason }) });
const LOOK_AGAIN = 'Хүлээн авах аккаунт өөрчлөгдсөн байна. Нэрээ дахин бичнэ үү.';

// The money is in, and has not been asked back.
const PAID = [ORDER_STATUS.PAYMENT_APPROVED, ORDER_STATUS.FULFILLMENT_PENDING, ORDER_STATUS.FULFILLMENT_PROCESSING, ORDER_STATUS.COMPLETED];

// Someone who signed in meanwhile orders as themselves.
function signedOutOnly(req, res, next) {
  if (req.session.userId) return refuse(res, 409, 'Та Roblox аккаунтаараа нэвтэрсэн байна. Хуудсаа шинэчилнэ үү.', 'account_changed');
  next();
}

module.exports = function registerGuestRoutes(app, { gamepassController }, { dbHelpers }) {
  // Whose account is it? The buyer sees the name and picture before paying.
  app.post('/guest/recipient', writeLimiter, requireBrowserContext, noStore, signedOutOnly, async (req, res) => {
    const name = guests.cleanName(req.body?.username);
    if (!name) return refuse(res, 400, 'Roblox нэрээ шалгана уу. 3–20 тэмдэгт, зөвхөн латин үсэг, тоо, доогуур зураас байна.');
    try {
      const found = await guests.findRecipient(name);
      if (!found) return refuse(res, 404, `@${name} нэртэй Roblox аккаунт олдсонгүй. Username-ээ шалгаад дахин бичнэ үү.`);
      guests.confirmRecipient(req, found);
      res.json({
        success: true,
        user: { id: found.robloxId, username: found.username, displayName: found.displayName, avatar: await guests.headshot(found.robloxId) }
      });
    } catch (error) {
      console.error('Looking up a Roblox username failed:', error.message);
      refuse(res, 502, 'Roblox хариу өгсөнгүй. Түр хүлээгээд дахин оролдоно уу.');
    }
  });

  // Can the group pay that account this amount right now? Asked before the
  // buyer is shown how it will be delivered and what it costs. Moves nothing.
  // publicDataLimiter: checking again must not use up the right to order.
  app.post('/guest/vip', publicDataLimiter, requireBrowserContext, noStore, signedOutOnly, async (req, res) => {
    const chosen = guests.confirmedRecipient(req, req.body?.recipientId);
    if (!chosen) return refuse(res, 409, LOOK_AGAIN, 'account_changed');
    if (!await gamepassController.constructor.validTopup(req.body)) return refuse(res, 400, '100-аас доошгүй бүхэл тоогоор Robux хэмжээг оруулна уу.');
    try {
      const quote = await gamepassController.quotePackage(null, req.body.packageId, req.body.robuxAmount);
      const [vip, guestManual] = await Promise.all([
        checkRecipientVip(dbHelpers, chosen.robloxId, { robux: quote.deliveredRobux }),
        isMethodEnabled(dbHelpers, 'guestManual')
      ]);
      if (!['ready', 'not_member'].includes(vip.status)) console.log(`Guest VIP check: ${vip.status} (${vip.reason}).`);
      res.json({ success: true, vip: publicVip(vip), guestManual, robux: quote.deliveredRobux, amountMnt: quote.amountMnt });
    } catch (error) {
      if (error.code === 'PACKAGE_NOT_FOUND') return refuse(res, 400, error.message);
      console.error('Quoting a guest order failed:', error.message);
      refuse(res, 500, 'Захиалгыг шалгаж чадсангүй. Дахин оролдоно уу.');
    }
  });

  // `method` is what the buyer was shown and agreed to: 'group' is automatic,
  // and refused unless Roblox still allows it. Anything else an admin delivers.
  app.post('/guest/orders', writeLimiter, noStore, signedOutOnly, async (req, res) => {
    const chosen = guests.confirmedRecipient(req, req.body?.recipientId);
    if (!chosen) return refuse(res, 409, LOOK_AGAIN, 'account_changed');
    // How we reach whoever paid. Never sent back: only admins see it.
    const phone = cleanPhone(req.body?.phoneNumber);
    if (!phone) return refuse(res, 400, PHONE_MESSAGE, 'phone_required');
    try {
      req.guest = await guests.guestFor(dbHelpers, req, chosen);
      await promisify(dbHelpers.saveGuestPhone)(phone, req.guest.id);
    } catch (error) {
      console.error('Starting a guest order failed:', error.message);
      return refuse(res, 500, 'Захиалга үүсгэж чадсангүй. Дахин оролдоно уу.');
    }
    if (req.body.fruitId !== undefined) return gamepassController.createFruitOrder(req, res);
    return req.body.method === 'group'
      ? gamepassController.createGroupOrder(req, res)
      : gamepassController.createManualOrder(req, res);
  });

  // The automatic delivery they were promised is not certain any more, and
  // they chose an admin instead. Only before paying, and only on their word.
  app.post('/guest/orders/:id/operator', writeLimiter, noStore, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1 || req.body?.confirmed !== true) return refuse(res, 400, 'Үйлдлээ баталгаажуулна уу.');
    if (!contactUrl()) return refuse(res, 503, MESSENGER_NOT_CONFIGURED_MESSAGE);
    try {
      const order = await orders.getOrder(dbHelpers, id);
      if (!order || !await guests.buyerOf(dbHelpers, req, order)) return refuse(res, 404, 'Захиалга олдсонгүй.');
      if (order.delivery_method !== 'manual') {
        if (!await isMethodEnabled(dbHelpers, 'guestManual')) return refuse(res, 403, MANUAL_DISABLED_MESSAGE, 'manual_disabled');
        const { changes } = await promisify(dbHelpers.switchGroupOrderToManual)(id, OPEN_FOR_BUYER);
        if (!changes) return refuse(res, 409, 'Захиалгын төлөв өөрчлөгдсөн байна. Төлөвөө шинэчилнэ үү.');
      }
      res.json({ success: true, deliveryMethod: 'manual' });
    } catch (error) {
      console.error('Moving a guest order to an admin failed:', error.message);
      refuse(res, 500, 'Захиалгыг өөрчилж чадсангүй. Дахин оролдоно уу.');
    }
  });

  // Is the account a paid order went to in our Roblox group? The order screen
  // asks them to join if not. Only for paid orders: nobody is asked before.
  app.get('/guest/orders/:id/group', publicDataLimiter, noStore, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return refuse(res, 400, 'Захиалгын ID буруу байна.');
    try {
      const order = await orders.getOrder(dbHelpers, id);
      const buyer = order && await guests.buyerOf(dbHelpers, req, order);
      if (!buyer?.guest) return refuse(res, 404, 'Захиалга олдсонгүй.');
      if (!PAID.includes(order.status)) return refuse(res, 409, 'Төлбөр хараахан баталгаажаагүй байна.', 'not_paid');
      const groupId = (await promisify(dbHelpers.getSetting)('group_id'))?.value;
      if (!groupId) return refuse(res, 503, 'Группийн мэдээлэл алга байна.', 'group_not_configured');
      const [isMember, requiredDays] = await Promise.all([
        RobloxGroup.isGroupMember(groupId, buyer.recipientId), getRequiredDays(dbHelpers)
      ]);
      res.json({ success: true, isMember, requiredDays, groupUrl: isMember ? null : `https://www.roblox.com/communities/${groupId}` });
    } catch (error) {
      console.error('Checking the group for a guest order failed:', error.message);
      refuse(res, 502, 'Группийн гишүүнчлэлийг шалгаж чадсангүй. Дахин оролдоно уу.');
    }
  });

  // Every order placed from this browser by username, finished ones too. Kept
  // readable after signing in: they are still this browser's receipts.
  app.get('/guest/orders', noStore, async (req, res) => {
    try {
      const key = await guests.ownerKey(dbHelpers, req);
      if (!key) return refuse(res, 401, 'Захиалга олдсонгүй.');
      res.json({ success: true, gamePasses: await promisify(dbHelpers.getGuestOrders)(key) });
    } catch (error) {
      console.error('Reading guest orders failed:', error.message);
      refuse(res, 500, 'Захиалга уншиж чадсангүй.');
    }
  });
};

// Both hosted gateways approve orders only from authenticated callbacks.
const wire = require('../services/wire');
const bonum = require('../services/bonum');
const orders = require('../services/orders');
const { applyConfirmedPayment } = require('../services/payments');
const { attemptGroupDelivery, checkBuyerVip } = require('../services/group-delivery');
const { attemptGamePassDelivery } = require('../services/gamepass-delivery');
const { loadBuyerContext } = require('../services/buyer-context');
const { VIP_INELIGIBLE_MESSAGE } = require('../services/group-vip');
const { vipCapacity, overCapacityMessage } = require('../services/group-balance');
const { contactUrl } = require('../services/manual-route');
const { isMethodEnabled } = require('../services/delivery-methods');
const { describeDeliveryFailure } = require('../services/delivery-errors');
const { ORDER_STATUS } = require('../services/order-status');
const { buyerOf } = require('../services/guest-buyer');
const { checkRecipientVip, publicVip } = require('../services/recipient-vip');

function provider() {
  return (process.env.PAYMENT_PROVIDER || 'bonum').trim().toLowerCase();
}
function checkoutReady() {
  return provider() === 'wire' ? wire.isConfigured() : provider() === 'bonum' && bonum.isConfigured();
}

const NOT_AVAILABLE = 'Онлайн төлбөр одоогоор идэвхгүй байна. Түр хүлээгээд дахин оролдоно уу.';

class PaymentController {
  constructor(dbHelpers, RobloxAuth) {
    this.dbHelpers = dbHelpers;
    this.RobloxAuth = RobloxAuth;
  }

  // Deliver the moment the payment is confirmed: the group pays a VIP buyer,
  // and the bot buys the game pass of everyone on «Энгийн цэнэглэлт». Failure
  // here is not a payment problem — the order is approved and queued. The
  // poller picks a group order up again; a game pass waits for an admin.
  async deliverIfApproved(result, providerLabel) {
    if (!result.applied || result.entityType !== 'order') return;
    try {
      const order = await orders.getOrder(this.dbHelpers, result.entityId);
      if (order?.delivery_method === 'gamepass') {
        const outcome = await attemptGamePassDelivery(this.dbHelpers, this.RobloxAuth, order);
        if (!outcome.delivered) {
          console.error(`Order #${order.id}: the bot did not buy the game pass [${outcome.reason}]: ${outcome.message || ''}`);
        }
        return;
      }
      await attemptGroupDelivery(this.dbHelpers, result.entityId);
    } catch (deliveryError) {
      if (deliveryError.code !== 'WRONG_METHOD' && deliveryError.code !== 'GROUP_NOT_CONFIGURED') {
        const failure = describeDeliveryFailure(deliveryError);
        console.error(
          `Immediate delivery after ${providerLabel} payment for order #${result.entityId} `
          + `[${failure.action}]: ${failure.message}`
        );
      }
    }
  }

  // The check that runs when a buyer presses «Төлөх», before the payment page
  // opens. A buyer on «Энгийн цэнэглэлт» pays first and is asked to join our
  // Roblox group on the order screen afterwards; every other method needs them
  // in it to pay. A member who can
  // already be paid out by the group, by Roblox's own answer, is moved onto the group payout, so the webhook delivers it
  // straight away.
  //
  // Roblox being unreachable must not stop a sale, so any failure here lets
  // the payment through unchanged.
  async groupGateBeforePayment(order) {
    if (!['robux_send', 'gamepass', 'group', 'manual'].includes(order.delivery_method)) return {};
    try {
      const { db, user, settings } = await loadBuyerContext(this.dbHelpers, order.user_id);
      const groupId = settings.group_id;
      if (!groupId || !user?.roblox_id) return {};

      // A join request sent a moment ago is accepted here, so "join, come
      // back, press pay" works on the first try.
      const eligibility = await checkBuyerVip(db, user, groupId);
      if (!eligibility.isMember) {
        if (order.delivery_method === 'gamepass') return {};
        return { joinRequired: true, groupUrl: `https://www.roblox.com/communities/${groupId}` };
      }

      // Roblox would refuse this payout, so do not take the money for it.
      if (order.delivery_method === 'group' && eligibility.status === 'ineligible') {
        return { payoutRestricted: true };
      }

      if (!eligibility.eligible) return {};

      // More than the group holds would leave the buyer waiting for a top-up:
      // refuse a VIP order, and leave any other order on its own method.
      const tooMuch = overCapacityMessage(
        Number(order.delivered_robux || order.price),
        await vipCapacity(db, groupId, { fresh: true })
      );
      if (tooMuch) return order.delivery_method === 'group' ? { overCapacity: tooMuch } : {};

      if (order.delivery_method !== 'group') {
        await new Promise((resolve, reject) => {
          this.dbHelpers.switchOrderToGroup(order.id, (error) => (error ? reject(error) : resolve()));
        });
        console.log(`Order #${order.id} moved from ${order.delivery_method} to group payout before payment.`);
      }
      return {};
    } catch (error) {
      console.error(`Group check before payment for order #${order.id} failed:`, error.message);
      return {};
    }
  }

  // The same check for a guest's order. They were told how it will be delivered and
  // are asked again if that changed, so it is never moved, and an automatic
  // order goes to payment only on a fresh yes from Roblox.
  async guestGate(order) {
    if (order.delivery_method !== 'group') return {};
    const { roblox_id: robloxId } = await orders.getOrderWithUser(this.dbHelpers, order.id);
    const vip = await checkRecipientVip(this.dbHelpers, robloxId, {
      robux: Number(order.delivered_robux || order.price), fresh: true
    });
    return vip.status === 'ready' ? {} : { guestVip: publicVip(vip) };
  }

  // Provider availability and support contact for operator delivery.
  async getPaymentMethods(req, res) {
    res.json({
      success: true,
      provider: provider() === 'wire' ? 'wire' : 'bonum',
      available: checkoutReady(),
      wire: provider() === 'wire' && wire.isConfigured(),
      bonum: provider() === 'bonum' && bonum.isConfigured(),
      contactUrl: contactUrl(),
      // Whether an admin may be offered to someone ordering by username.
      guestManual: await isMethodEnabled(this.dbHelpers, 'guestManual')
    });
  }

  // Where Bonum sends the browser after checkout. Derived from the request
  // unless PUBLIC_BASE_URL pins it. Robux orders go back to the front door's
  // checkout, which resumes the open order and tracks it; gift cards go to
  // the Orders tab, where their code appears.
  returnUrl(req, path = '/app#orders') {
    const base = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    return `${base}${path}`;
  }

  async startCheckout(res, order, req) {
    if (!checkoutReady()) return res.status(503).json({ success: false, error: NOT_AVAILABLE });
    const { reference, amountMnt, returnPath } = order;
    if (provider() === 'wire') {
      try {
        const invoice = await wire.createInvoice(this.dbHelpers, {
          ownerId: req.session.userId, ...order, amountMnt: Number(amountMnt)
        });
        if (invoice.processing) return res.status(409).json({ success: false,
          error: 'Төлбөрийг шалгаж байна. Дахин төлөх хэрэггүй. Захиалгын төлөвөө шинэчилнэ үү.' });
        return res.json({ success: true, ...invoice });
      } catch (error) {
        console.error('Wire checkout failed:', error.message);
        return res.status(502).json({ success: false, error: 'QPay төлбөрийн хуудас нээж чадсангүй. Дахин оролдоно уу.' });
      }
    }
    try {
      const invoice = await bonum.createInvoice({
        reference,
        amountMnt,
        returnUrl: this.returnUrl(req, returnPath)
      });
      res.json({ success: true, followUpLink: invoice.followUpLink, invoiceId: invoice.invoiceId });
    } catch (error) {
      if (error.code === 'BONUM_NOT_CONFIGURED') {
        return res.status(503).json({ success: false, error: NOT_AVAILABLE });
      }
      console.error('Create Bonum invoice error:', error.response?.data || error.message);
      res.status(502).json({ success: false, error: 'Төлбөрийн хуудас нээж чадсангүй. Дахин оролдоно уу.' });
    }
  }

  // POST /orders/:id/checkout
  //
  // Ownership is checked because an order id is a small integer: without it
  // anyone logged in could open checkout against someone else's order.
  // PAYMENT_SUBMITTED stays excluded: an order already being paid (or whose
  // older bank receipt is in review) must not be paid twice.
  async createOrderInvoice(req, res) {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId < 1) {
      return res.status(400).json({ success: false, error: 'Захиалгын ID буруу байна.' });
    }
    if (!checkoutReady()) {
      return res.status(503).json({ success: false, error: NOT_AVAILABLE });
    }

    try {
      const order = await orders.getOrder(this.dbHelpers, orderId);
      if (!order) {
        return res.status(404).json({ success: false, error: 'Захиалга олдсонгүй.' });
      }
      const buyer = await buyerOf(this.dbHelpers, req, order);
      if (!buyer) {
        return res.status(403).json({ success: false, error: 'Энэ захиалга танийх биш байна.' });
      }
      if (String(req.body?.recipientId) !== buyer.recipientId) {
        return res.status(409).json({ success: false, reason: 'account_changed',
          error: 'Хүлээн авах аккаунт өөрчлөгдсөн байна. Хуудсаа шинэчлээд дахин шалгана уу.' });
      }
      if (![ORDER_STATUS.AWAITING_PAYMENT, ORDER_STATUS.PAYMENT_REJECTED].includes(order.status)) {
        return res.status(409).json({
          success: false,
          error: 'Энэ захиалга төлбөр хүлээх төлөвт биш байна.'
        });
      }

      const gate = buyer.guest ? await this.guestGate(order) : await this.groupGateBeforePayment(order);
      if (gate.guestVip) {
        return res.status(409).json({
          success: false, reason: 'guest_vip_changed', vip: gate.guestVip,
          error: 'Шууд цэнэглэх боломжтой эсэхийг одоогоор баталгаажуулж чадсангүй. Төлбөр аваагүй байна.'
        });
      }
      if (gate.joinRequired) {
        return res.status(409).json({
          success: false,
          error: 'Төлбөр төлөхийн өмнө манай Roblox группд нэгдэнэ үү.',
          reason: 'group_join_required',
          groupUrl: gate.groupUrl
        });
      }

      if (gate.payoutRestricted) {
        return res.status(409).json({
          success: false,
          error: VIP_INELIGIBLE_MESSAGE,
          reason: 'payout_restricted'
        });
      }

      if (gate.overCapacity) {
        return res.status(409).json({ success: false, error: gate.overCapacity, reason: 'group_balance_low' });
      }

      await this.startCheckout(res, {
        entityType: 'order', entityId: order.id, ownerId: order.user_id,
        reference: order.payment_reference,
        amountMnt: order.amount_mnt,
        returnPath: '/#checkout'
      }, req);
    } catch (error) {
      console.error('Hosted order invoice error:', error);
      res.status(500).json({ success: false, error: 'Төлбөрийн хуудас нээж чадсангүй.' });
    }
  }

  // POST /gift-cards/:id/checkout
  async createGiftCardInvoice(req, res) {
    const giftCardId = Number(req.params.id);
    if (!Number.isInteger(giftCardId) || giftCardId < 1) {
      return res.status(400).json({ success: false, error: 'Бэлгийн картын ID буруу байна.' });
    }
    if (!checkoutReady()) {
      return res.status(503).json({ success: false, error: NOT_AVAILABLE });
    }

    try {
      const card = await new Promise((resolve, reject) => {
        this.dbHelpers.getGiftCardById(giftCardId, (error, row) => (error ? reject(error) : resolve(row)));
      });
      if (!card) {
        return res.status(404).json({ success: false, error: 'Бэлгийн карт олдсонгүй.' });
      }
      if (card.purchaser_user_id !== req.session.userId) {
        return res.status(403).json({ success: false, error: 'Энэ бэлгийн карт танийх биш байна.' });
      }
      if (card.status !== 'awaiting_payment') {
        return res.status(409).json({ success: false, error: 'Энэ бэлгийн карт төлбөр хүлээх төлөвт биш байна.' });
      }

      await this.startCheckout(res, {
        entityType: 'gift_card', entityId: card.id, returnPath: '/app#orders',
        reference: card.payment_reference,
        amountMnt: card.price_mnt
      }, req);
    } catch (error) {
      console.error('Hosted gift card invoice error:', error);
      res.status(500).json({ success: false, error: 'Төлбөрийн хуудас нээж чадсангүй.' });
    }
  }

  // Keep accepting valid callbacks for outstanding intents during a provider
  // change. Registering the endpoint only requires the signing secret.
  async handleWireWebhook(req, res) {
    if (!wire.hasWebhook()) return res.sendStatus(503);
    const raw = req.rawBody || req.body;
    if (!wire.verify(raw, req.get('WirePayment-Signature'))) return res.sendStatus(401);
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return res.sendStatus(400); }
    try {
      const result = await wire.processEvent(this.dbHelpers, event);
      if (!result.applied && !result.duplicate && event?.type === 'payment_intent.succeeded')
        console.warn('Wire payment needs review:', event.id, result.reason);
      await this.deliverIfApproved(result, 'Wire');
      return res.json({ success: true, applied: result.applied, reason: result.reason });
    } catch {
      console.error('Wire webhook processing failed. Awaiting retry.');
      return res.sendStatus(500);
    }
  }

  /**
   * @returns {{ status: number, body: object }}
   */
  async processBonumWebhook(rawBody, signature) {
    if (!bonum.isConfigured()) {
      return { status: 503, body: { success: false, error: 'Not configured' } };
    }
    if (!bonum.verifyChecksum(rawBody, signature)) {
      console.warn('Bonum webhook rejected: checksum did not verify.');
      return { status: 401, body: { success: false, error: 'Invalid checksum' } };
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { status: 400, body: { success: false, error: 'Invalid JSON' } };
    }

    const verified = bonum.parseWebhook(payload);
    if (!verified?.paid) {
      // Failed, expired, or not a payment event. Acknowledge so Bonum stops
      // sending it; there is nothing to credit.
      return { status: 200, body: { success: true, applied: false, reason: 'NOT_PAID' } };
    }

    try {
      const result = await applyConfirmedPayment(this.dbHelpers, {
        provider: 'bonum',
        providerPaymentId: verified.providerPaymentId,
        reference: verified.reference,
        amountMnt: verified.amountMnt
      });

      await this.deliverIfApproved(result, 'Bonum');

      return { status: 200, body: { success: true, applied: result.applied, reason: result.reason } };
    } catch (error) {
      console.error('Bonum webhook error:', error);
      // A database failure is worth a retry; the idempotency claim makes a
      // retry of a half-processed payment safe.
      return { status: 500, body: { success: false, error: 'Processing failed' } };
    }
  }

  // POST /payments/bonum/webhook
  //
  // Unauthenticated by necessity — Bonum's server calls it. What protects the
  // money is the x-checksum-v2 HMAC: nothing in the body is read until it
  // verifies against the raw bytes Bonum sent.
  async handleBonumWebhook(req, res) {
    const rawBody = req.rawBody || (Buffer.isBuffer(req.body) ? req.body : null);
    const signature = req.get(bonum.CHECKSUM_HEADER);
    const { status, body } = await this.processBonumWebhook(rawBody, signature);
    res.status(status).json(body);
  }

  // GET /admin/payments — what the gateway has sent, applied or not.
  async listPayments(req, res) {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    try {
      const payments = await new Promise((resolve, reject) => {
        this.dbHelpers.getPayments(limit, (error, rows) => (error ? reject(error) : resolve(rows)));
      });
      res.json({ success: true, payments });
    } catch (error) {
      console.error('List payments error:', error);
      res.status(500).json({ success: false, error: 'Төлбөрийн бүртгэлийг авч чадсангүй.' });
    }
  }
}

module.exports = PaymentController;

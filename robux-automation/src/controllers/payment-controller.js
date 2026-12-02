// Paying for orders and gift cards. Bonum's hosted checkout is the only way
// to pay: QPay and bank transfer with an uploaded receipt were removed.
//
// The browser is only ever handed a link to go to. Whether a payment counts
// is decided by Bonum's signed webhook — nothing the browser does or is
// redirected back with can approve anything.
const bonum = require('../services/bonum');
const orders = require('../services/orders');
const { applyConfirmedPayment } = require('../services/payments');
const { attemptGroupDelivery, admitUserJoinRequest } = require('../services/group-delivery');
const { checkEligibility, checkPurchaseUnlock } = require('../services/group-eligibility');
const { contactUrl } = require('../services/manual-route');
const { describeDeliveryFailure } = require('../services/delivery-errors');
const { ORDER_STATUS } = require('../services/order-status');

const NOT_AVAILABLE = 'Онлайн төлбөр одоогоор идэвхгүй байна. Түр хүлээгээд дахин оролдоно уу.';

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

class PaymentController {
  constructor(dbHelpers) {
    this.dbHelpers = dbHelpers;
  }

  // Deliver immediately for a buyer who is already group-eligible. Failure
  // here is not a payment problem — the order is approved and queued, and the
  // poller will pick it up.
  async deliverIfApproved(result, providerLabel) {
    if (!result.applied || result.entityType !== 'order') return;
    try {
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
  // opens. Every buyer has to be in our Roblox group to pay. A member who can
  // already be paid out by the group (first purchase 14+ days ago, and in the
  // group 14+ days) is moved onto the group payout, so the webhook delivers it
  // straight away.
  //
  // Roblox being unreachable must not stop a sale, so any failure here lets
  // the payment through unchanged.
  async groupGateBeforePayment(order) {
    if (!['robux_send', 'gamepass', 'group'].includes(order.delivery_method)) return {};
    try {
      const groupId = await new Promise((resolve, reject) => {
        this.dbHelpers.getSetting('group_id', (error, row) => (error ? reject(error) : resolve(row?.value || '')));
      });
      if (!groupId) return {};
      const user = await new Promise((resolve, reject) => {
        this.dbHelpers.getUserById(order.user_id, (error, row) => (error ? reject(error) : resolve(row)));
      });
      if (!user?.roblox_id) return {};

      // A join request sent a moment ago is accepted here, so "join, come
      // back, press pay" works on the first try.
      await admitUserJoinRequest(this.dbHelpers, user, groupId);
      const eligibility = await checkEligibility(this.dbHelpers, user, groupId);
      if (!eligibility.isMember) {
        return { joinRequired: true, groupUrl: `https://www.roblox.com/communities/${groupId}` };
      }

      if (order.delivery_method !== 'group' && eligibility.eligible) {
        const purchase = await checkPurchaseUnlock(this.dbHelpers, order.user_id);
        if (purchase.unlocked) {
          await new Promise((resolve, reject) => {
            this.dbHelpers.switchOrderToGroup(order.id, (error) => (error ? reject(error) : resolve()));
          });
          console.log(`Order #${order.id} moved from ${order.delivery_method} to group payout before payment.`);
        }
      }
      return {};
    } catch (error) {
      console.error(`Group check before payment for order #${order.id} failed:`, error.message);
      return {};
    }
  }

  // GET /payments/methods — whether the storefront can take payment at all,
  // and whether it is the test checkout. Also where buyers contact us (our
  // Facebook page) after paying for an admin-delivered order.
  getPaymentMethods(req, res) {
    res.json({ success: true, bonum: bonum.isConfigured(), mock: bonum.isMock(), contactUrl: contactUrl() });
  }

  // Where Bonum sends the browser after checkout. Derived from the request
  // unless PUBLIC_BASE_URL pins it. Robux orders go back to the front door's
  // checkout, which resumes the open order and tracks it; gift cards go to
  // the Orders tab, where their code appears.
  returnUrl(req, path = bonum.MOCK_RETURN_PATHS[1]) {
    const base = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    return `${base}${path}`;
  }

  async startBonumCheckout(res, { reference, amountMnt, returnPath }, req) {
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

  // POST /orders/:id/bonum-invoice
  //
  // Ownership is checked because an order id is a small integer: without it
  // anyone logged in could open checkout against someone else's order.
  // PAYMENT_SUBMITTED stays excluded: an order already being paid (or whose
  // older bank receipt is in review) must not be paid twice.
  async createBonumOrderInvoice(req, res) {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId < 1) {
      return res.status(400).json({ success: false, error: 'Захиалгын ID буруу байна.' });
    }
    if (!bonum.isConfigured()) {
      return res.status(503).json({ success: false, error: NOT_AVAILABLE });
    }

    try {
      const order = await orders.getOrder(this.dbHelpers, orderId);
      if (!order) {
        return res.status(404).json({ success: false, error: 'Захиалга олдсонгүй.' });
      }
      if (order.user_id !== req.session.userId) {
        return res.status(403).json({ success: false, error: 'Энэ захиалга танийх биш байна.' });
      }
      if (![ORDER_STATUS.AWAITING_PAYMENT, ORDER_STATUS.PAYMENT_REJECTED].includes(order.status)) {
        return res.status(409).json({
          success: false,
          error: 'Энэ захиалга төлбөр хүлээх төлөвт биш байна.'
        });
      }

      const gate = await this.groupGateBeforePayment(order);
      if (gate.joinRequired) {
        return res.status(409).json({
          success: false,
          error: 'Төлбөр төлөхийн өмнө манай Roblox группд нэгдэнэ үү.',
          reason: 'group_join_required',
          groupUrl: gate.groupUrl
        });
      }

      await this.startBonumCheckout(res, {
        reference: order.payment_reference,
        amountMnt: order.amount_mnt,
        returnPath: bonum.MOCK_RETURN_PATHS[0]
      }, req);
    } catch (error) {
      console.error('Bonum order invoice error:', error);
      res.status(500).json({ success: false, error: 'Төлбөрийн хуудас нээж чадсангүй.' });
    }
  }

  // POST /gift-cards/:id/bonum-invoice
  async createBonumGiftCardInvoice(req, res) {
    const giftCardId = Number(req.params.id);
    if (!Number.isInteger(giftCardId) || giftCardId < 1) {
      return res.status(400).json({ success: false, error: 'Бэлгийн картын ID буруу байна.' });
    }
    if (!bonum.isConfigured()) {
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

      await this.startBonumCheckout(res, {
        reference: card.payment_reference,
        amountMnt: card.price_mnt
      }, req);
    } catch (error) {
      console.error('Bonum gift card invoice error:', error);
      res.status(500).json({ success: false, error: 'Төлбөрийн хуудас нээж чадсангүй.' });
    }
  }

  /**
   * Everything the webhook does, given its raw bytes and signature. Shared by
   * the real webhook route and the test checkout's "pay" button, so the test
   * exercises the exact path a real payment takes.
   *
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
        provider: bonum.isMock() ? 'bonum-mock' : 'bonum',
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

  // ---------------------------------------------------------------------------
  // Test checkout (BONUM_MOCK=1 only)
  // ---------------------------------------------------------------------------

  // On a deployed site anyone could press "pay" on the test checkout and get
  // Robux for nothing, so there it only works for a signed-in admin. Locally
  // (NODE_ENV not production) anyone can, which is the point of testing.
  //
  // BONUM_MOCK_OPEN=1 opens it to every visitor on the deployed site too, for
  // testing with fresh buyer accounts on other devices. DANGEROUS while set:
  // anyone can mark an order paid and receive real Robux. Turn it off as soon
  // as testing ends. It only matters while BONUM_MOCK=1 — with real Bonum
  // keys configured the mock checkout does not exist at all.
  mockPayAllowed(req) {
    if (process.env.NODE_ENV !== 'production') return true;
    if (String(process.env.BONUM_MOCK_OPEN || '').trim() === '1') return true;
    return Boolean(req.session && req.session.adminId);
  }

  renderMockPage(res, { title, body, status = 200 }) {
    const nonce = (res.locals && res.locals.cspNonce) || '';
    res.status(status).type('html').send(`<!doctype html>
<html lang="mn">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)}</title>
  <style nonce="${nonce}">
    :root { color-scheme: dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #202120; color: #fff; }
    main { width: min(26rem, calc(100% - 2rem)); padding: 1.5rem; border: 1px solid #3a3c3a; border-radius: 1.5rem; background: #232423; box-sizing: border-box; }
    .tag { display: inline-block; padding: .25rem .6rem; border-radius: 999px; background: #6b4b10; color: #ffd27a; font-size: .75rem; font-weight: 700; letter-spacing: .04em; }
    h1 { font-size: 1.3rem; margin: .8rem 0 .4rem; }
    p { color: #b9bcb9; line-height: 1.55; margin: 0 0 1rem; }
    dl { display: grid; grid-template-columns: auto 1fr; gap: .4rem 1rem; margin: 0 0 1.25rem; }
    dt { color: #8f938f; } dd { margin: 0; font-weight: 600; text-align: right; }
    .btn { display: block; box-sizing: border-box; width: 100%; min-height: 50px; border: 0; border-radius: 999px; padding: .85rem 1rem; font: inherit; font-weight: 700; text-align: center; text-decoration: none; cursor: pointer; background: #3faa4d; color: #06210b; }
    .btn.ghost { margin-top: .6rem; background: none; border: 1px solid #4a4c4a; color: #fff; }
  </style>
</head>
<body><main>${body}</main></body>
</html>`);
  }

  // GET /payments/bonum/mock-checkout?tx=…&amount=…&sig=…
  mockCheckoutPage(req, res) {
    if (!bonum.isMock()) return res.status(404).type('text').send('Not found');

    const tx = String(req.query.tx || '');
    const amount = String(req.query.amount || '');
    const sig = String(req.query.sig || '');
    if (!bonum.verifyMockInvoice(tx, amount, sig)) {
      return this.renderMockPage(res, {
        title: 'Буруу нэхэмжлэл',
        status: 400,
        body: '<span class="tag">ТУРШИЛТ</span><h1>Буруу нэхэмжлэл</h1><p>Энэ төлбөрийн холбоос хүчингүй байна.</p><a class="btn ghost" href="/app#orders">Буцах</a>'
      });
    }

    const reference = bonum.referenceFromTransactionId(tx) || tx;
    const back = bonum.mockReturnPath(req.query.back);
    const allowed = this.mockPayAllowed(req);
    const action = allowed
      ? `<form method="post" action="/payments/bonum/mock-checkout/pay">
          <input type="hidden" name="tx" value="${escapeHtml(tx)}">
          <input type="hidden" name="amount" value="${escapeHtml(amount)}">
          <input type="hidden" name="sig" value="${escapeHtml(sig)}">
          <input type="hidden" name="back" value="${escapeHtml(back)}">
          <button class="btn" type="submit">Төлсөн гэж үзэх</button>
        </form>`
      : '<p>Туршилтын төлбөрийг зөвхөн админ хийнэ. Энэ хөтчөөр /admin-login.html-д нэвтэрнэ үү.</p>';
    this.renderMockPage(res, {
      title: 'Туршилтын төлбөр',
      body: `<span class="tag">ТУРШИЛТ · ЖИНХЭНЭ МӨНГӨ ОРОХГҮЙ</span>
        <h1>Bonum төлбөрийн симуляц</h1>
        <p>Bonum-ын жинхэнэ төлбөрийн хуудасны оронд. «Төлсөн» дарвал Bonum-ын илгээх баталгааг яг адилаар үүсгэж, захиалгыг баталгаажуулна.</p>
        <dl><dt>Код</dt><dd>${escapeHtml(reference)}</dd><dt>Дүн</dt><dd>${escapeHtml(Number(amount).toLocaleString('en-US'))}₮</dd></dl>
        ${action}
        <a class="btn ghost" href="${escapeHtml(back)}">Цуцлах</a>`
    });
  }

  // POST /payments/bonum/mock-checkout/pay
  async mockCheckoutPay(req, res) {
    if (!bonum.isMock()) return res.status(404).type('text').send('Not found');
    if (!this.mockPayAllowed(req)) {
      return this.renderMockPage(res, {
        title: 'Зөвшөөрөлгүй',
        status: 403,
        body: '<span class="tag">ТУРШИЛТ</span><h1>Зөвшөөрөлгүй</h1><p>Туршилтын төлбөрийг зөвхөн нэвтэрсэн админ хийнэ.</p><a class="btn ghost" href="/app#orders">Буцах</a>'
      });
    }

    const tx = String(req.body?.tx || '');
    const amount = String(req.body?.amount || '');
    if (!bonum.verifyMockInvoice(tx, amount, String(req.body?.sig || ''))) {
      return res.status(400).type('text').send('Invalid invoice');
    }
    if (process.env.NODE_ENV === 'production' && !(req.session && req.session.adminId)) {
      console.warn(`Mock payment for ${tx} by a non-admin (BONUM_MOCK_OPEN=1)`);
    }

    const { raw, signature } = bonum.buildMockPaidWebhook({ transactionId: tx, amountMnt: amount });
    const { body } = await this.processBonumWebhook(raw, signature);
    if (!body.applied) {
      console.warn(`Mock Bonum payment for ${tx} not applied: ${body.reason || body.error}`);
    }
    // Like real Bonum: back to where the invoice said, where the status now
    // shows. Only allowlisted paths, so this is never an open redirect.
    res.redirect(303, bonum.mockReturnPath(req.body?.back));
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

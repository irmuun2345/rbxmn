const assert = require('assert');
const crypto = require('crypto');
const { ORDER_STATUS } = require('../src/services/order-status');

// The Bonum webhook is open to the internet and approves orders with no human
// in the loop. The only thing standing between a forged POST and free Robux
// is the x-checksum-v2 HMAC, so most of these tests are ways to get past it.

process.env.BONUM_APP_SECRET = 'test-app-secret';
process.env.BONUM_TERMINAL_ID = 'TERM-1';
process.env.BONUM_CHECKSUM_KEY = 'test-checksum-key';

const bonum = require('../src/services/bonum');
const PaymentController = require('../src/controllers/payment-controller');

function createStubDb() {
  const order = {
    id: 41,
    user_id: 7,
    amount_mnt: 36000,
    status: ORDER_STATUS.AWAITING_PAYMENT,
    payment_reference: 'RBX-K7M2QP'
  };
  const state = { order, payments: [], audit: [], nextPaymentId: 1 };

  return {
    state,
    findByPaymentReference(reference, callback) {
      if (reference === order.payment_reference) {
        return callback(null, { id: order.id, owner_id: 7, amount_mnt: order.amount_mnt, status: order.status, entity_type: 'order' });
      }
      callback(null, null);
    },
    claimPayment(payment, callback) {
      if (state.payments.some((p) => p.provider === payment.provider && p.provider_payment_id === payment.providerPaymentId)) {
        return callback(null, { duplicate: true });
      }
      const row = {
        id: state.nextPaymentId++,
        provider: payment.provider,
        provider_payment_id: payment.providerPaymentId,
        payment_reference: payment.paymentReference,
        amount_mnt: payment.amountMnt,
        outcome: payment.outcome
      };
      state.payments.push(row);
      callback(null, { duplicate: false, id: row.id });
    },
    updatePaymentOutcome(id, outcome, reason, callback) {
      const row = state.payments.find((p) => p.id === id);
      if (row) { row.outcome = outcome; row.reason = reason; }
      callback(null, { changes: row ? 1 : 0 });
    },
    transitionOrderStatus(id, fromStatuses, toStatus, extra, callback) {
      const from = Array.isArray(fromStatuses) ? fromStatuses : [fromStatuses];
      if (id !== order.id || !from.includes(order.status)) return callback(null, { changes: 0 });
      order.status = toStatus;
      callback(null, { changes: 1 });
    },
    creditReferralEarning(orderId, callback) { callback(null, { changes: 0 }); },
    appendAuditLog(entry, callback) { state.audit.push(entry); callback(null, {}); },
    getOrderWithUser(id, callback) {
      callback(null, id === order.id ? { ...order, delivery_method: 'group', roblox_id: '555' } : null);
    },
    getSetting(key, callback) { callback(null, { value: '' }); },
    getActiveSellerBot(callback) { callback(null, null); }
  };
}

function sign(raw, key = process.env.BONUM_CHECKSUM_KEY) {
  return crypto.createHmac('sha256', key).update(raw).digest('hex');
}

function paidEvent(overrides = {}) {
  return {
    type: 'PAYMENT',
    status: 'SUCCESS',
    message: 'ok',
    body: {
      amount: 36000,
      currency: 'MNT',
      terminalId: 'TERM-1',
      invoiceId: 'inv-001',
      paymentVendor: 'QPAY',
      status: 'PAID',
      transactionId: 'RBX-K7M2QP-LZ3K9A',
      ...overrides
    }
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function fakeReq(raw, signature) {
  return {
    rawBody: Buffer.from(raw),
    body: JSON.parse(raw),
    get(name) { return name.toLowerCase() === 'x-checksum-v2' ? signature : undefined; }
  };
}

async function deliver(db, raw, signature) {
  const res = fakeRes();
  await new PaymentController(db).handleBonumWebhook(fakeReq(raw, signature), res);
  return res;
}

async function testSignedPaymentApproves() {
  const db = createStubDb();
  const raw = JSON.stringify(paidEvent());
  const res = await deliver(db, raw, sign(raw));

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.applied, true);
  assert.equal(db.state.order.status, ORDER_STATUS.FULFILLMENT_PENDING, 'a signed payment must queue delivery');
  assert.equal(db.state.payments[0].provider, 'bonum');
  assert.equal(db.state.payments[0].provider_payment_id, 'inv-001');
  console.log('  ✓ a correctly signed PAID webhook approves the order with no receipt');
}

async function testUnsignedWebhookCreditsNothing() {
  const db = createStubDb();
  const raw = JSON.stringify(paidEvent());
  const res = await deliver(db, raw, undefined);

  assert.equal(res.statusCode, 401);
  assert.equal(db.state.order.status, ORDER_STATUS.AWAITING_PAYMENT);
  assert.equal(db.state.payments.length, 0);
  console.log('  ✓ a webhook with no checksum credits nothing');
}

async function testWrongKeyCreditsNothing() {
  const db = createStubDb();
  const raw = JSON.stringify(paidEvent());
  const res = await deliver(db, raw, sign(raw, 'attacker-guess'));

  assert.equal(res.statusCode, 401);
  assert.equal(db.state.payments.length, 0);
  console.log('  ✓ a webhook signed with the wrong key credits nothing');
}

async function testTamperedBodyCreditsNothing() {
  // Sign a cheap payment, then swap in a different reference/amount.
  const db = createStubDb();
  const signed = JSON.stringify(paidEvent({ amount: 100 }));
  const tampered = JSON.stringify(paidEvent({ amount: 36000 }));
  const res = await deliver(db, tampered, sign(signed));

  assert.equal(res.statusCode, 401);
  assert.equal(db.state.order.status, ORDER_STATUS.AWAITING_PAYMENT);
  console.log('  ✓ a body altered after signing is rejected');
}

async function testFailedPaymentIsAcknowledgedNotApplied() {
  const db = createStubDb();
  const event = paidEvent({ status: 'EXPIRED' });
  event.status = 'FAILED';
  const raw = JSON.stringify(event);
  const res = await deliver(db, raw, sign(raw));

  assert.equal(res.statusCode, 200, 'acknowledged so Bonum stops retrying');
  assert.equal(res.body.applied, false);
  assert.equal(db.state.payments.length, 0);
  console.log('  ✓ a failed/expired event is acknowledged and credits nothing');
}

async function testOtherTerminalIsIgnored() {
  const db = createStubDb();
  const raw = JSON.stringify(paidEvent({ terminalId: 'SOMEONE-ELSE' }));
  const res = await deliver(db, raw, sign(raw));

  assert.equal(res.body.applied, false);
  assert.equal(db.state.payments.length, 0);
  console.log('  ✓ a payment to a different terminal is not ours to credit');
}

async function testUnderpaymentRefused() {
  const db = createStubDb();
  const raw = JSON.stringify(paidEvent({ amount: 1000 }));
  const res = await deliver(db, raw, sign(raw));

  assert.equal(res.body.applied, false);
  assert.equal(res.body.reason, 'UNDERPAID');
  assert.equal(db.state.order.status, ORDER_STATUS.AWAITING_PAYMENT);
  console.log('  ✓ a signed underpayment is recorded, not fulfilled');
}

async function testReplayIsIgnored() {
  const db = createStubDb();
  const raw = JSON.stringify(paidEvent());
  await deliver(db, raw, sign(raw));
  const second = await deliver(db, raw, sign(raw));

  assert.equal(second.body.applied, false);
  assert.equal(db.state.payments.length, 1);
  console.log('  ✓ a replayed webhook is refused by the idempotency claim');
}

function testTransactionIdRoundTrip() {
  const id = bonum.buildTransactionId('RBX-K7M2QP');
  assert.notEqual(id, 'RBX-K7M2QP', 'each invoice gets its own transaction id');
  assert.equal(bonum.referenceFromTransactionId(id), 'RBX-K7M2QP');
  assert.equal(bonum.referenceFromTransactionId('RBX-K7M2QP'), 'RBX-K7M2QP');
  assert.equal(bonum.referenceFromTransactionId('rbx-k7m2qp-abc'), 'RBX-K7M2QP');
  assert.equal(bonum.referenceFromTransactionId('nonsense with spaces'), null);
  console.log('  ✓ transaction ids map back to the order reference');
}

// ---------------------------------------------------------------------------
// Test mode (BONUM_MOCK=1)
// ---------------------------------------------------------------------------

function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) {
    saved[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Promise.resolve().then(fn).finally(restore);
}

const MOCK_ONLY = {
  BONUM_MOCK: '1', BONUM_APP_SECRET: undefined, BONUM_TERMINAL_ID: undefined, BONUM_CHECKSUM_KEY: undefined
};

function mockRes() {
  return {
    statusCode: 200, body: null, location: null, html: null,
    status(code) { this.statusCode = code; return this; },
    type() { return this; },
    send(body) { this.html = body; return this; },
    json(body) { this.body = body; return this; },
    redirect(code, url) { this.statusCode = code; this.location = url; return this; }
  };
}

async function testMockCheckoutApprovesThroughRealHandler() {
  await withEnv({ ...MOCK_ONLY, NODE_ENV: 'development' }, async () => {
    assert.equal(bonum.isConfigured(), true);
    assert.equal(bonum.isMock(), true);

    const invoice = await bonum.createInvoice({ reference: 'RBX-K7M2QP', amountMnt: 36000, returnUrl: 'x' });
    assert.ok(invoice.followUpLink.startsWith('/payments/bonum/mock-checkout?'), 'link stays on this site');
    const params = new URL(invoice.followUpLink, 'http://local').searchParams;

    const db = createStubDb();
    const controller = new PaymentController(db);

    const page = mockRes();
    controller.mockCheckoutPage({ query: Object.fromEntries(params), session: {} }, page);
    assert.equal(page.statusCode, 200);
    assert.ok(page.html.includes('mock-checkout/pay'), 'pay button offered locally');

    const pay = mockRes();
    await controller.mockCheckoutPay({ body: Object.fromEntries(params), session: {} }, pay);
    assert.equal(pay.statusCode, 303);
    assert.equal(pay.location, '/app#orders');
    assert.equal(db.state.order.status, ORDER_STATUS.FULFILLMENT_PENDING, 'mock payment approves via the real path');
    assert.equal(db.state.payments[0].provider, 'bonum-mock', 'recorded as a test payment');
  });
  console.log('  ✓ test checkout approves the order through the real webhook path');
}

async function testMockInvoiceCannotBeCheapened() {
  await withEnv({ ...MOCK_ONLY, NODE_ENV: 'development' }, async () => {
    const invoice = await bonum.createInvoice({ reference: 'RBX-K7M2QP', amountMnt: 36000, returnUrl: 'x' });
    const params = Object.fromEntries(new URL(invoice.followUpLink, 'http://local').searchParams);
    const db = createStubDb();
    const pay = mockRes();
    await new PaymentController(db).mockCheckoutPay({ body: { ...params, amount: '1' }, session: {} }, pay);
    assert.equal(pay.statusCode, 400);
    assert.equal(db.state.order.status, ORDER_STATUS.AWAITING_PAYMENT);
  });
  console.log('  ✓ editing the amount on the test checkout link is refused');
}

async function testMockPayNeedsAdminInProduction() {
  await withEnv({ ...MOCK_ONLY, NODE_ENV: 'production' }, async () => {
    const invoice = await bonum.createInvoice({ reference: 'RBX-K7M2QP', amountMnt: 36000, returnUrl: 'x' });
    const params = Object.fromEntries(new URL(invoice.followUpLink, 'http://local').searchParams);

    const db = createStubDb();
    const customer = mockRes();
    await new PaymentController(db).mockCheckoutPay({ body: params, session: { userId: 7 } }, customer);
    assert.equal(customer.statusCode, 403, 'a customer cannot get free Robux from the test checkout');
    assert.equal(db.state.order.status, ORDER_STATUS.AWAITING_PAYMENT);

    const admin = mockRes();
    await new PaymentController(db).mockCheckoutPay({ body: params, session: { adminId: 1 } }, admin);
    assert.equal(admin.statusCode, 303);
    assert.equal(db.state.order.status, ORDER_STATUS.FULFILLMENT_PENDING);
  });
  console.log('  ✓ on a deployed site only an admin can pay on the test checkout');
}

async function testRealKeysDisableMock() {
  // Back to real credentials (set at the top of this file) with BONUM_MOCK
  // still on: mock is ignored, and a mock-signed webhook is not believed.
  await withEnv({ BONUM_MOCK: '1' }, async () => {
    assert.equal(bonum.isMock(), false);
    const { raw, signature } = bonum.buildMockPaidWebhook({ transactionId: 'RBX-K7M2QP-X', amountMnt: 36000 });
    const db = createStubDb();
    const res = await deliver(db, raw.toString('utf8'), signature);
    assert.equal(res.statusCode, 401);
    assert.equal(db.state.payments.length, 0);

    const page = mockRes();
    new PaymentController(db).mockCheckoutPage({ query: {}, session: {} }, page);
    assert.equal(page.statusCode, 404, 'the test checkout disappears once Bonum is live');
  });
  console.log('  ✓ real Bonum keys switch the test checkout off and its signatures stop working');
}

async function testMockFlagToleratesWhitespace() {
  await withEnv({ ...MOCK_ONLY, BONUM_MOCK: '1\r' }, async () => {
    assert.equal(bonum.isMock(), true, 'PowerShell-piped "1\\r" still turns test mode on');
  });
  console.log('  ✓ BONUM_MOCK with a stray carriage return still counts');
}

async function testNothingConfiguredMeansNoPayment() {
  await withEnv({ ...MOCK_ONLY, BONUM_MOCK: undefined }, async () => {
    assert.equal(bonum.isConfigured(), false);
    const db = createStubDb();
    const res = mockRes();
    await new PaymentController(db).createBonumOrderInvoice({ params: { id: '41' }, session: { userId: 7 } }, res);
    assert.equal(res.statusCode, 503);
  });
  console.log('  ✓ with neither Bonum nor test mode, checkout reports unavailable');
}

async function run() {
  await testSignedPaymentApproves();
  await testUnsignedWebhookCreditsNothing();
  await testWrongKeyCreditsNothing();
  await testTamperedBodyCreditsNothing();
  await testFailedPaymentIsAcknowledgedNotApplied();
  await testOtherTerminalIsIgnored();
  await testUnderpaymentRefused();
  await testReplayIsIgnored();
  testTransactionIdRoundTrip();
  await testMockCheckoutApprovesThroughRealHandler();
  await testMockInvoiceCannotBeCheapened();
  await testMockPayNeedsAdminInProduction();
  await testRealKeysDisableMock();
  await testMockFlagToleratesWhitespace();
  await testNothingConfiguredMeansNoPayment();
  console.log('Bonum webhook tests passed');
}

run().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);

const crypto = require('crypto');
const axios = require('axios');

// Bonum PSP (ecommerce gateway) adapter.
//
// The buyer is redirected to Bonum's hosted checkout (QPay, bank apps, card),
// pays there, and Bonum POSTs a webhook to /payments/bonum/webhook. That
// webhook is what approves the order — the browser redirect back to us
// (`callback` below) proves nothing and is only a convenience for the buyer.
//
// Trust model, and how it differs from qpay.js:
//
// Bonum's invoice-status endpoint is documented as *test only*, so there is no
// server-to-server "ask the provider what happened" step to lean on. Instead,
// every webhook carries `x-checksum-v2`: an HMAC-SHA256 of the raw request
// body under a key only Bonum and this server hold (BONUM_CHECKSUM_KEY). A
// forged webhook cannot produce that signature, so a body that verifies is
// as good as Bonum saying it, and one that does not is thrown away unread.
//
// parseWebhook() returns the same { paid, reference, amountMnt,
// providerPaymentId } shape qpay.verifyPayment() does, so payments.js does
// not need to know which gateway it is talking to.

const BASE_URL = (process.env.BONUM_BASE_URL || 'https://apis.bonum.mn').replace(/\/+$/, '');
const TIMEOUT_MS = 15000;
const INVOICE_TTL_SECONDS = 30 * 60;
const CHECKSUM_HEADER = 'x-checksum-v2';

// ---------------------------------------------------------------------------
// Test mode (BONUM_MOCK=1)
// ---------------------------------------------------------------------------
//
// Until Bonum issues real credentials there is nothing to pay into, so the
// checkout cannot be exercised end to end. BONUM_MOCK=1 stands in for Bonum:
// createInvoice() returns a link to our own fake checkout page
// (/payments/bonum/mock-checkout), whose "pay" button builds the exact webhook
// Bonum would send, signs it, and runs it through the real webhook handler.
// Everything after the signature check — matching the reference, the amount
// rules, the idempotency claim, approving the order, delivery — is the code
// production will run.
//
// Real credentials always win: once BONUM_APP_SECRET, BONUM_TERMINAL_ID and
// BONUM_CHECKSUM_KEY are all set, BONUM_MOCK is ignored.
//
// The mock signing key is derived from SESSION_SECRET, which never leaves the
// server, so nobody outside can sign a mock webhook either. Every serverless
// instance derives the same key, so a checkout page served by one instance can
// be paid on another.
const MOCK_TERMINAL_ID = 'MOCK-TERMINAL';
const MOCK_KEY = crypto
  .createHmac('sha256', process.env.SESSION_SECRET || crypto.randomBytes(32))
  .update('bonum-mock-checksum-v1')
  .digest('hex');

// Trimmed for the same reason as BONUM_MOCK: a key pasted or piped with a
// trailing newline would otherwise never match Bonum's signatures.
function realConfig() {
  return {
    appSecret: String(process.env.BONUM_APP_SECRET || '').trim(),
    terminalId: String(process.env.BONUM_TERMINAL_ID || '').trim(),
    checksumKey: String(process.env.BONUM_CHECKSUM_KEY || '').trim()
  };
}

function hasRealCredentials() {
  const { appSecret, terminalId, checksumKey } = realConfig();
  return Boolean(appSecret && terminalId && checksumKey);
}

// Trimmed and lenient: a value piped in from PowerShell arrives as "1\r",
// and an exact === '1' silently left test mode off.
function isMock() {
  const flag = String(process.env.BONUM_MOCK || '').trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(flag) && !hasRealCredentials();
}

function config() {
  if (isMock()) return { appSecret: '', terminalId: MOCK_TERMINAL_ID, checksumKey: MOCK_KEY };
  return realConfig();
}

// All three are required. Without the checksum key we could create invoices
// but never safely believe the webhook that says they were paid — and an
// invoice nobody can confirm is worse than offering no button at all.
function isConfigured() {
  return hasRealCredentials() || isMock();
}

// The fake checkout link carries the invoice in its query string. Signed so a
// buyer cannot edit the amount on the way to the "pay" button.
function mockInvoiceSignature(transactionId, amountMnt) {
  return crypto.createHmac('sha256', MOCK_KEY).update(`invoice|${transactionId}|${amountMnt}`).digest('hex');
}

function verifyMockInvoice(transactionId, amountMnt, signature) {
  const expected = mockInvoiceSignature(String(transactionId), String(amountMnt));
  const given = String(signature || '');
  return given.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

/**
 * The webhook Bonum would send for a paid invoice, signed with the mock key.
 * Only usable in mock mode: verifyChecksum checks against the real key
 * otherwise, which this never has.
 */
function buildMockPaidWebhook({ transactionId, amountMnt }) {
  const raw = Buffer.from(JSON.stringify({
    type: 'PAYMENT',
    status: 'SUCCESS',
    message: 'mock payment',
    body: {
      amount: Number(amountMnt),
      currency: 'MNT',
      terminalId: MOCK_TERMINAL_ID,
      invoiceId: `mock-${crypto.randomBytes(8).toString('hex')}`,
      paymentVendor: 'MOCK',
      status: 'PAID',
      transactionId
    }
  }));
  const signature = crypto.createHmac('sha256', MOCK_KEY).update(raw).digest('hex');
  return { raw, signature };
}

function notConfigured() {
  return Object.assign(
    new Error('Онлайн төлбөр тохируулагдаагүй байна.'),
    { code: 'BONUM_NOT_CONFIGURED' }
  );
}

// ---------------------------------------------------------------------------
// Access token
// ---------------------------------------------------------------------------

// auth/create is rate-limited by Bonum (429 on frequent calls), so the token
// is cached per process and refreshed a minute before it lapses.
let cachedToken = null;

async function getAccessToken({ forceRefresh = false } = {}) {
  if (!isConfigured()) throw notConfigured();

  if (!forceRefresh && cachedToken && cachedToken.expiresAt > Date.now() + 60000) {
    return cachedToken.token;
  }

  const { appSecret, terminalId } = config();
  const response = await axios.get(`${BASE_URL}/bonum-gateway/ecommerce/auth/create`, {
    headers: {
      Authorization: `AppSecret ${appSecret}`,
      'X-TERMINAL-ID': terminalId
    },
    timeout: TIMEOUT_MS
  });

  const token = response.data?.accessToken;
  if (!token) throw new Error('Bonum access token авч чадсангүй.');

  const ttlMs = Number(response.data?.expiresIn) * 1000;
  cachedToken = {
    token,
    // Documented as 1800s; fall back to 25 minutes if it is ever missing.
    expiresAt: Date.now() + (Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 25 * 60 * 1000)
  };
  return token;
}

// Retries once on 401: the cached token can lapse between the check above and
// the request landing.
async function authorized(request) {
  let token = await getAccessToken();
  try {
    return await request(token);
  } catch (error) {
    if (error.response?.status !== 401) throw error;
    token = await getAccessToken({ forceRefresh: true });
    return request(token);
  }
}

// ---------------------------------------------------------------------------
// Transaction ids
// ---------------------------------------------------------------------------

// Bonum wants a transactionId unique per invoice, but a buyer can open the
// checkout, close it, and press the button again for the same order. So the
// order's RBX-XXXXXX reference gets a time suffix, and the webhook strips it
// back off. The reference alphabet has no '-' after the prefix, so the split
// is unambiguous.
function buildTransactionId(reference) {
  return `${reference}-${Date.now().toString(36).toUpperCase()}`;
}

function referenceFromTransactionId(transactionId) {
  const match = /^([A-Z]+-[A-Z0-9]+)(?:-[A-Z0-9]+)?$/i.exec(String(transactionId || '').trim());
  return match ? match[1].toUpperCase() : null;
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

/**
 * Creates a hosted-checkout invoice and returns where to send the buyer.
 *
 * @param {object} input
 *   reference   — the order / gift card's RBX-XXXXXX code
 *   amountMnt   — the amount from OUR database, never from the client
 *   returnUrl   — where Bonum sends the browser after checkout
 */
// Where the test checkout may send the browser back to. The real Bonum is
// handed a full URL; the mock only ever redirects to one of these, so a
// crafted ?back= can never make it an open redirect. The first is the front
// door's checkout (Robux orders), the second the Orders tab (gift cards, and
// the fallback).
const MOCK_RETURN_PATHS = ['/#checkout', '/app#orders'];

function mockReturnPath(value) {
  return MOCK_RETURN_PATHS.includes(value) ? value : MOCK_RETURN_PATHS[1];
}

function returnPathOf(returnUrl) {
  try {
    const url = new URL(String(returnUrl || ''), 'http://local');
    return mockReturnPath(`${url.pathname}${url.hash}`);
  } catch {
    return MOCK_RETURN_PATHS[1];
  }
}

async function createInvoice({ reference, amountMnt, returnUrl }) {
  if (!isConfigured()) throw notConfigured();

  const transactionId = buildTransactionId(reference);

  if (isMock()) {
    const amount = Math.round(Number(amountMnt));
    const query = new URLSearchParams({
      tx: transactionId,
      amount: String(amount),
      sig: mockInvoiceSignature(transactionId, String(amount)),
      back: returnPathOf(returnUrl)
    });
    return {
      invoiceId: `mock-invoice-${transactionId}`,
      // Same-origin path: the fake checkout is served by this app.
      followUpLink: `/payments/bonum/mock-checkout?${query}`,
      transactionId
    };
  }

  const response = await authorized((token) => axios.post(
    `${BASE_URL}/bonum-gateway/ecommerce/invoices`,
    {
      amount: Math.round(Number(amountMnt)),
      callback: returnUrl,
      transactionId,
      expiresIn: INVOICE_TTL_SECONDS
    },
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Accept-Language': 'mn',
        'Content-Type': 'application/json'
      },
      timeout: TIMEOUT_MS
    }
  ));

  // Accept both a bare and an enveloped response, since the two documented
  // service families answer differently.
  const data = response.data?.body || response.data || {};
  if (!data.followUpLink) throw new Error('Bonum нэхэмжлэлийн холбоос ирсэнгүй.');

  return {
    invoiceId: data.invoiceId || null,
    followUpLink: data.followUpLink,
    transactionId
  };
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

/**
 * Does `signature` match an HMAC of `rawBody` under our checksum key?
 *
 * Constant-time compare, and false (never a throw) for anything malformed —
 * the caller's only question is "may I read this body", and every doubt
 * answers no.
 */
function verifyChecksum(rawBody, signature) {
  const { checksumKey } = config();
  if (!checksumKey || !rawBody || !signature) return false;

  const expected = crypto
    .createHmac('sha256', checksumKey)
    .update(rawBody)
    .digest('hex');

  const given = String(signature).trim().toLowerCase();
  if (given.length !== expected.length || !/^[0-9a-f]+$/.test(given)) return false;

  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(given, 'utf8'));
}

/**
 * Reads a webhook body that has ALREADY passed verifyChecksum.
 *
 * Returns null for anything that is not a successful invoice payment to our
 * own terminal — failed, expired, card-token and subscription events are all
 * "nothing to credit".
 */
function parseWebhook(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (String(payload.type || '').toUpperCase() !== 'PAYMENT') return null;
  if (String(payload.status || '').toUpperCase() !== 'SUCCESS') return null;

  const body = payload.body || {};
  if (String(body.status || '').toUpperCase() !== 'PAID') return null;

  // Belt and braces: a correctly signed event for some other terminal is not
  // a payment to us. Only enforced when Bonum includes the field.
  const { terminalId } = config();
  if (body.terminalId && String(body.terminalId) !== String(terminalId)) return null;

  const providerPaymentId = String(body.invoiceId || body.transactionId || '').trim();

  return {
    paid: true,
    // The invoice id is unique per checkout and can only be paid once, which
    // makes it the right idempotency key for payments.js.
    providerPaymentId,
    reference: referenceFromTransactionId(body.transactionId),
    amountMnt: Number(body.amount),
    vendor: body.paymentVendor || null
  };
}

module.exports = {
  CHECKSUM_HEADER,
  isConfigured,
  isMock,
  verifyMockInvoice,
  buildMockPaidWebhook,
  createInvoice,
  MOCK_RETURN_PATHS,
  mockReturnPath,
  verifyChecksum,
  parseWebhook,
  buildTransactionId,
  referenceFromTransactionId,
  getAccessToken
};

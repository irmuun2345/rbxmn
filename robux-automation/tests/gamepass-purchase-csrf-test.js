const assert = require('assert');
const axios = require('axios');
const RobloxGroup = require('../src/services/roblox-group');

// The bot's game pass purchase, modelled on the exact exchange roblox.com's
// Store tab had with Roblox on 2026-11-18:
//
//   POST apis.roblox.com/game-passes/v1/game-passes/{productId}/purchase  (the PRODUCT id, not the pass id)
//   body { expectedPrice, idempotencyKey }
//   -> 403 + rblx-challenge-type: chef (empty script, useContinueMode false)
//   -> same request again with the three challenge headers -> 200 purchased
//
// Plus the CSRF fallback (token taken from Roblox's own refusal) and the
// "dead cookie" message.

function rejectWith(status, headers = {}, data = {}) {
  return Promise.reject(Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, headers, data }
  }));
}

const PASS_URL = 'https://apis.roblox.com/game-passes/v1/game-passes/3731179502/purchase';
const CHEF_METADATA = Buffer.from(JSON.stringify({
  userId: '10911155521',
  challengeId: 'us-central-test-challenge',
  contentInlineBase64: Buffer.from('(() => {})();').toString('base64'),
  sharedParameters: { shouldAnalyze: false, useContinueMode: false, renderNativeChallenge: false },
  expectedSymbols: [],
  browserTrackerId: '1786075975014008'
})).toString('base64');

(async () => {
  const originalPost = axios.post;
  const calls = [];
  const quietError = console.error;
  const quietWarn = console.warn;
  console.error = () => {};
  console.warn = () => {};

  try {
    // ---- The captured flow: CSRF from the refusal, then chef, then success.
    axios.post = (url, body, options = {}) => {
      const headers = options.headers || {};
      calls.push({ url, body, headers });
      if (url.includes('authentication-ticket') || url.includes('logout')) return rejectWith(401);
      if (url === PASS_URL) {
        if (!headers['X-CSRF-TOKEN']) return rejectWith(403, { 'x-csrf-token': 'fresh-token' });
        if (!headers['rblx-challenge-type']) {
          return rejectWith(403, {
            'rblx-challenge-id': 'us-central-test-challenge',
            'rblx-challenge-type': 'chef',
            'rblx-challenge-metadata': CHEF_METADATA
          });
        }
        assert.equal(headers['rblx-challenge-type'], 'chef');
        assert.deepEqual(
          JSON.parse(Buffer.from(headers['rblx-challenge-metadata'], 'base64').toString('utf8')),
          { userId: '10911155521', challengeId: 'us-central-test-challenge', browserTrackerId: '1786075975014008' },
          'answered exactly as the browser did'
        );
        return Promise.resolve({ data: { purchased: true, reason: 'Success', price: 572 }, headers: {} });
      }
      throw new Error(`unexpected ${url}`);
    };

    const result = await RobloxGroup.buyGamePass({
      gamePassId: '2094977044', productId: '3731179502', expectedPrice: 572, idempotencyKey: 'key-for-order-1', cookie: 'cookie-A'
    });
    assert.equal(result.purchased, true);
    const purchases = calls.filter((c) => c.url === PASS_URL);
    assert.equal(purchases.length, 3, 'csrf refusal, chef challenge, success');
    for (const call of purchases) {
      assert.deepEqual(call.body, { expectedPrice: 572, idempotencyKey: 'key-for-order-1' },
        'the website\'s body, with one key across every retry');
    }
    assert.ok(!calls.some((c) => c.url.includes('/challenge/v1/continue')), 'no continue call when useContinueMode is false');
    console.log('  ✓ buys through the website\'s endpoint, answering the chef check like the browser');

    // ---- Roblox refusing the purchase (200, purchased:false) is an error.
    axios.post = (url, body, options = {}) => {
      if (url === PASS_URL && options.headers['X-CSRF-TOKEN']) {
        return Promise.resolve({ data: { purchased: false, reason: 'InsufficientFunds', errorMsg: 'Not enough Robux' } });
      }
      if (url === PASS_URL) return rejectWith(403, { 'x-csrf-token': 't' });
      return rejectWith(401);
    };
    await assert.rejects(
      RobloxGroup.buyGamePass({ gamePassId: '2094977044', productId: '3731179502', expectedPrice: 572, idempotencyKey: 'k', cookie: 'cookie-D' }),
      (error) => error.code === 'PURCHASE_REFUSED' && /Not enough Robux/.test(error.message)
    );
    console.log('  ✓ a refused purchase (e.g. not enough Robux) is reported, not treated as success');

    // ---- A dead bot cookie is reported as such.
    axios.post = (url) => {
      if (url === PASS_URL) return rejectWith(401, {}, { errors: [{ message: 'Authorization has been denied' }] });
      return rejectWith(401);
    };
    await assert.rejects(
      RobloxGroup.buyGamePass({ gamePassId: '2094977044', productId: '3731179502', expectedPrice: 572, idempotencyKey: 'k', cookie: 'cookie-B' }),
      (error) => error.code === 'BOT_COOKIE_INVALID' && error.preflight === true
    );
    console.log('  ✓ an invalid bot cookie surfaces as "update the bot cookie"');

    // ---- Group payouts keep the old contract: a failed prefetch is a clean
    // csrfFailure, and the payout body is never sent.
    calls.length = 0;
    axios.post = (url) => {
      calls.push({ url });
      return rejectWith(403, {}, 'blocked');
    };
    RobloxGroup.getGroupFunds = async () => 100000;
    await assert.rejects(
      RobloxGroup.sendPayout(1, 2, 100, 'cookie-C'),
      (error) => error.csrfFailure === true
    );
    assert.ok(!calls.some((c) => c.url.includes('/payouts')), 'payout never sent without a token');
    console.log('  ✓ group payouts still stop cleanly when no token can be had');
  } finally {
    axios.post = originalPost;
    console.error = quietError;
    console.warn = quietWarn;
  }

  console.log('Game pass purchase tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

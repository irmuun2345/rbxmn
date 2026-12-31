// Ordering with only a Roblox username: what a guest can do, and that typing
// somebody's name never opens that person's account or orders.
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
Object.assign(process.env, {
  DATABASE_URL: '', PGLITE_PATH: '', NODE_ENV: 'test', PAYMENT_PROVIDER: 'wire', PUBLIC_BASE_URL: 'https://shop.example',
  WIRE_API_KEY: 'sk_live_localfixture', WIRE_WEBHOOK_SECRET: 'whsec_localfixture',
  FACEBOOK_PAGE_URL: 'https://www.facebook.com/test'
});
const axios = require('axios');
let robloxDown = false;
axios.defaults.adapter = async (config) => {
  const answer = (data) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
  if (robloxDown) throw new Error('Roblox is down');
  if (config.url.includes('usernames/users')) {
    const [name] = JSON.parse(config.data).usernames;
    const known = { devtester: [999000001, 'DevTester'], littleone: [777, 'LittleOne'] }[name.toLowerCase()];
    return answer({ data: known ? [{ id: known[0], name: known[1], displayName: 'Shown' }] : [] });
  }
  if (config.url.includes('avatar-headshot')) return answer({ data: [{ imageUrl: 'https://evil.example/x.png' }] });
  throw new Error('no external HTTP: ' + config.url);
};
const { db, dbHelpers } = require('../src/models/db');
require('./session-fixture');
const app = require('../src/app');
const { writeLimiter } = require('../src/middleware/anti-scraping');

// The box on /app takes the names this server takes, no more and no fewer.
{
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/app.html'), 'utf8');
  const [, form] = page.match(/<form[^>]*id="guest-form"[^>]*>([\s\S]*?)<\/form>/);
  const box = new RegExp(`^(?:${form.match(/pattern="([^"]+)"/)[1]})$`, 'v');
  const { cleanName } = require('../src/services/guest-buyer');
  for (const name of ['LittleOne', '@LittleOne', 'a_1', 'ab', 'x'.repeat(20), 'x'.repeat(21), 'two words', 'Кирилл', '@@name', '']) {
    assert.equal(box.test(name), cleanName(name) !== null, name);
  }
}

const http = global.fetch;
const intents = [];
global.fetch = async (url, options) => {
  assert.ok(url.startsWith('https://api.wire.mn/v1/'), 'no external HTTP');
  if (options.method === 'GET') return Response.json(intents.find((each) => url.endsWith(each.id)));
  if (url.endsWith('/cancel')) return Response.json(Object.assign(intents.find((each) => url.includes(each.id)), { status: 'canceled' }));
  const body = JSON.parse(options.body);
  if (url.endsWith('payment_intents')) {
    intents.push({ ...body, id: 'pi_' + intents.length, object: 'payment_intent', status: 'requires_payment_method' });
    return Response.json(intents.at(-1));
  }
  return Response.json({ ...body, id: 'cs_' + intents.length, status: 'open', url: 'https://pay.wire.mn/c/cs_' + intents.length });
};

async function run() {
  await db.ready();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const sql = async (q, args = []) => (await db.client.query(q, args)).rows;
  // One browser each, with its own cookie.
  const browser = () => {
    let cookie = '';
    return async (path, body) => {
      for (const key of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) await writeLimiter.resetKey(key);
      const res = await http(base + path, {
        method: body ? 'POST' : 'GET', redirect: 'manual',
        headers: { cookie, 'user-agent': 'Mozilla/5.0 Test Browser', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        // Every guest order carries a phone number; see the test of that rule.
        body: body ? JSON.stringify(path === '/guest/orders' ? { phoneNumber: '99112233', ...body } : body) : undefined
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, ...(await res.json().catch(() => ({}))) };
    };
  };
  const status = async (id) => (await sql('SELECT status FROM game_passes WHERE id=$1', [id]))[0].status;
  try {
    // The real owner of the name, with an order of their own.
    const owner = browser();
    await owner('/test-session');
    const [{ id: ownerId }] = await sql("SELECT id FROM users WHERE username='DevTester'");
    const [mine] = await sql(`INSERT INTO game_passes(user_id,name,price,status,amount_mnt,payment_reference,delivery_method)
      VALUES ($1,'Test',400,'awaiting_payment',12000,'RBX-OWNER1','gamepass') RETURNING id`, [ownerId]);

    const guest = browser();
    for (const bad of ['', 'ab', 'has space', 'way_too_long_for_a_name', '<b>x</b>', null])
      assert.equal((await guest('/guest/recipient', { username: bad })).status, 400, String(bad));
    assert.equal((await guest('/guest/recipient', { username: 'nobody_here' })).status, 404);
    robloxDown = true;
    assert.equal((await guest('/guest/recipient', { username: 'DevTester' })).status, 502);
    robloxDown = false;
    assert.equal((await guest('/guest/orders')).status, 401);
    assert.equal((await guest('/guest/orders', { recipientId: '999000001', robuxAmount: 300 })).status, 409, 'nobody looked up yet');

    const found = await guest('/guest/recipient', { username: ' @devtester ' });
    assert.deepEqual(found.user, { id: '999000001', username: 'DevTester', displayName: 'Shown', avatar: null }, 'pictures only from Roblox');
    assert.equal((await sql('SELECT * FROM users')).length, 1, 'looking a name up stores nothing');
    assert.equal((await guest('/guest/orders', { recipientId: '777', robuxAmount: 300 })).status, 409);
    assert.equal((await guest('/guest/orders', { recipientId: '999000001', robuxAmount: 50 })).status, 400);

    const made = await guest('/guest/orders', { recipientId: '999000001', robuxAmount: 300 });
    assert.equal(made.status, 'awaiting_payment');
    assert.equal(made.deliveryMethod, 'manual');
    assert.equal(made.amountMnt, 8100, 'the ordinary price, and not the owner\'s discounts');
    assert.notEqual(made.orderId, mine.id);
    const [row] = await sql("SELECT u.* FROM users u JOIN game_passes g ON g.user_id=u.id WHERE g.id=$1", [made.orderId]);
    assert.notEqual(row.id, ownerId);
    assert.equal(row.roblox_id, null, 'never becomes the account it names');
    assert.equal(String(row.guest_roblox_id), '999000001');

    // The same order again, not a second one.
    assert.equal((await guest('/guest/orders', { recipientId: '999000001', robuxAmount: 300 })).orderId, made.orderId);
    // Another name while it is open: an order of its own, on its own account.
    await guest('/guest/recipient', { username: 'LittleOne' });
    const other = await guest('/guest/orders', { recipientId: '777', robuxAmount: 300 });
    assert.equal(other.status, 'awaiting_payment');
    assert.notEqual(other.orderId, made.orderId);

    // What the guest sees is their own orders and nothing of the account's.
    const listed = await guest('/guest/orders');
    assert.deepEqual(listed.gamePasses.map((each) => [each.id, each.recipient_id, each.recipient_username]),
      [[other.orderId, '777', 'LittleOne'], [made.orderId, '999000001', 'DevTester']]);
    for (const secret of ['fulfillment_error', 'delivery_hold', 'reviewed_by_admin_id', 'user_id', 'guest_owner'])
      assert.ok(!(secret in listed.gamePasses[0]), secret);
    // Each is paid for as itself: the other one's recipient does not fit.
    assert.equal((await guest(`/orders/${other.orderId}/checkout`, { recipientId: '999000001', confirmed: true })).reason, 'account_changed');
    const profile = await guest('/profile');
    assert.equal(profile.status, 401);
    assert.equal(profile.guest, true);
    for (const path of ['/gamepasses', '/transactions', '/gift-cards/mine', '/order/eligibility', '/group/membership'])
      assert.notEqual((await guest(path)).status, 200, path);
    const pay = { recipientId: '999000001', confirmed: true };
    for (const path of ['/create-gamepass', '/create-group-order', '/create-robux-send-order', '/create-manual-order'])
      assert.equal((await guest(path, { ...pay, robuxAmount: 300 })).status, 401, path);
    assert.equal((await guest(`/orders/${mine.id}/checkout`, pay)).status, 403);
    assert.equal((await guest(`/orders/${mine.id}/cancel`, { confirmed: true })).status, 404);
    // Nor the other way round, nor from another browser that typed the name.
    assert.deepEqual((await owner('/profile')).gamePasses.map((each) => each.id), [mine.id]);
    assert.equal((await owner(`/orders/${made.orderId}/checkout`, { recipientId: ownerId, confirmed: true })).status, 403);
    assert.equal((await owner('/guest/orders')).status, 401);
    const stranger = browser();
    assert.equal((await stranger(`/orders/${made.orderId}/checkout`, pay)).status, 401);
    await stranger('/guest/recipient', { username: 'DevTester' });
    assert.deepEqual((await stranger('/guest/orders')).gamePasses, [], 'typing the name shows nothing');
    assert.equal((await stranger(`/orders/${made.orderId}/checkout`, pay)).status, 403);
    const second = await stranger('/guest/orders', { recipientId: '999000001', fruitId: 'nope' });
    assert.equal(second.status, 400);
    assert.deepEqual((await stranger('/guest/orders')).gamePasses, []);
    assert.equal((await stranger(`/orders/${made.orderId}/cancel`, { confirmed: true })).status, 404);

    // Pay for it, as Wire confirms it.
    assert.equal((await guest(`/orders/${made.orderId}/checkout`, { ...pay, recipientId: '777' })).status, 409);
    const link = await guest(`/orders/${made.orderId}/checkout`, pay);
    assert.match(link.followUpLink || '', /^https:\/\/pay\.wire\.mn/);
    const raw = JSON.stringify({ id: 'evt', object: 'event', type: 'payment_intent.succeeded', data: { ...intents.at(-1), status: 'succeeded', charge: 'ch_1' } });
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', 'whsec_localfixture').update(t + '.' + raw).digest('hex');
    const hook = await http(base + '/payments/wire/webhook', { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'WirePayment-Signature': `t=${t},v1=${sig}` } });
    assert.equal((await hook.json()).applied, true);
    assert.ok(['payment_approved', 'fulfillment_pending'].includes(await status(made.orderId)));
    assert.equal((await guest(`/orders/${made.orderId}/cancel`, { confirmed: true })).status, 409, 'paid');

    // The admin sees whom to deliver to, and that nobody signed in.
    const rows = await new Promise((resolve, reject) => dbHelpers.getGamePassOrders((e, r) => (e ? reject(e) : resolve(r))));
    const queued = rows.find((each) => each.id === made.orderId);
    assert.equal(queued.username, 'DevTester');
    assert.equal(String(queued.roblox_id), '999000001');
    assert.equal(queued.guest, true);
    assert.equal(rows.find((each) => each.id === mine.id).guest, false);

    // A fruit, called off before paying; then the name may change.
    const child = browser();
    await child('/guest/recipient', { username: 'littleone' });
    const { fruits } = await import('../public/js/common/shop.mjs');
    const fruit = await child('/guest/orders', { recipientId: '777', fruitId: fruits[0].id });
    assert.equal(fruit.deliveryMethod, 'fruit');
    assert.equal((await child(`/orders/${fruit.orderId}/cancel`, { confirmed: true })).status, 'cancelled');
    await child('/guest/recipient', { username: 'DevTester' });
    assert.equal((await child('/guest/orders', { recipientId: '999000001', robuxAmount: 100 })).status, 'awaiting_payment');
    // The cancelled one is still a receipt.
    assert.deepEqual((await child('/guest/orders')).gamePasses.map((each) => each.status), ['awaiting_payment', 'cancelled']);

    // Two tabs ordering for the same account end up on one guest, and both
    // orders stay in the list.
    const tabs = browser();
    await tabs('/guest/recipient', { username: 'DevTester' });
    await tabs('/guest/recipient', { username: 'LittleOne' });
    const both = await Promise.all([
      tabs('/guest/orders', { recipientId: '999000001', robuxAmount: 100 }),
      tabs('/guest/orders', { recipientId: '777', robuxAmount: 200 })
    ]);
    assert.deepEqual((await tabs('/guest/orders')).gamePasses.map((each) => each.id).sort(), both.map((each) => each.orderId).sort());

    // Paid and on its way: the same thing again is that order, something else is new.
    await sql("UPDATE game_passes SET status='fulfillment_pending' WHERE id=$1", [both[0].orderId]);
    assert.equal((await tabs('/guest/orders', { recipientId: '999000001', robuxAmount: 100 })).orderId, both[0].orderId);
    assert.notEqual((await tabs('/guest/orders', { recipientId: '999000001', robuxAmount: 500 })).orderId, both[0].orderId);

    // A session from before orders had an owner key brings its order along,
    // and nobody else can claim that guest afterwards.
    const guests = require('../src/services/guest-buyer');
    const [{ id: early }] = await sql("INSERT INTO users(username,guest_username,guest_roblox_id) VALUES('Early#1','Early',4242) RETURNING id");
    const [{ id: earlyOrder }] = await sql(`INSERT INTO game_passes(user_id,name,price,status,amount_mnt,payment_reference,delivery_method)
      VALUES($1,'Test',100,'fulfillment_pending',3000,'RBX-EARLY1','manual') RETURNING id`, [early]);
    const before = { sessionID: 'one', session: { guest: { id: early } } };
    const thief = { sessionID: 'two', session: { guest: { id: early } } };
    assert.equal((await guests.buyerOf(dbHelpers, before, { id: earlyOrder, user_id: early })).recipientId, '4242');
    assert.equal(await guests.buyerOf(dbHelpers, thief, { id: earlyOrder, user_id: early }), null);
    assert.equal(before.session.guest, undefined);

    // No order without a number to call, and only an admin ever reads it.
    const caller = browser();
    await caller('/guest/recipient', { username: 'DevTester' });
    for (const phoneNumber of [undefined, '', '9911', '991122334', 'abcdefgh'])
      assert.equal((await caller('/guest/orders', { recipientId: '999000001', robuxAmount: 100, phoneNumber })).reason, 'phone_required');
    assert.deepEqual((await caller('/guest/orders')).gamePasses ?? [], []);
    const called = await caller('/guest/orders', { recipientId: '999000001', robuxAmount: 100, phoneNumber: '8811 2233' });
    assert.equal(called.status, 'awaiting_payment');
    assert.ok(!JSON.stringify([called, await caller('/guest/orders')]).includes('88112233'));
    const phoneOf = async (id) => (await new Promise((resolve, reject) => dbHelpers.getGamePassOrders((e, rows) => (e ? reject(e) : resolve(rows))))).find((each) => each.id === id).phone_number;
    assert.equal(await phoneOf(called.orderId), '88112233');
    assert.equal((await sql("SELECT 1 FROM phone_links p JOIN users u ON u.id=p.user_id WHERE u.username='DevTester'")).length, 0, 'not put on the real account');
    // Asked again with another number, the newest is the one to call.
    await caller('/guest/orders', { recipientId: '999000001', robuxAmount: 100, phoneNumber: '95112233' });
    assert.equal(await phoneOf(called.orderId), '95112233');

    // The price they were shown is the price they pay, or they are asked again.
    const priced = browser();
    await priced('/guest/recipient', { username: 'DevTester' });
    const shown = { recipientId: '999000001', robuxAmount: 300, robux: 300, amountMnt: 8000 };
    assert.equal((await priced('/guest/orders', shown)).reason, 'price_changed');
    assert.deepEqual((await priced('/guest/orders')).gamePasses, []);
    assert.equal((await priced('/guest/orders', { ...shown, amountMnt: 8100 })).status, 'awaiting_payment');

    console.log('guest-order-test passed');
  } finally { server.close(); }
  process.exit(0);
}
run().catch((error) => { console.error(error); process.exit(1); });

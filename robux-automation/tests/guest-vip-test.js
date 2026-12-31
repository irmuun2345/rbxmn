// Automatic group payout for an order placed by username only: when it is
// offered, that it is checked again before the money is taken and before
// anything is sent, and that nobody is ever paid twice. Roblox, Wire and the
// payout itself are stand-ins; nothing here leaves this process.
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
Object.assign(process.env, {
  DATABASE_URL: '', PGLITE_PATH: '', NODE_ENV: 'test', PAYMENT_PROVIDER: 'wire', PUBLIC_BASE_URL: 'https://shop.example',
  WIRE_API_KEY: 'sk_live_localfixture', WIRE_WEBHOOK_SECRET: 'whsec_localfixture',
  FACEBOOK_PAGE_URL: 'https://www.facebook.com/test'
});
delete process.env.ROBLOX_OPEN_CLOUD_API_KEY;
const axios = require('axios');
axios.defaults.adapter = async (config) => {
  const answer = (data) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
  if (config.url.includes('usernames/users')) {
    const [name] = JSON.parse(config.data).usernames;
    return answer({ data: [{ id: Number(name.replace(/\D/g, '')), name, displayName: name }] });
  }
  if (config.url.includes('avatar-headshot')) return answer({ data: [] });
  throw new Error('no external HTTP: ' + config.url);
};
const { db, dbHelpers } = require('../src/models/db');
require('./session-fixture');
const RobloxGroup = require('../src/services/roblox-group');
const { checkRecipientVip, publicVip } = require('../src/services/recipient-vip');
const { attemptGroupDelivery } = require('../src/services/group-delivery');
const { runGroupOrderSweep } = require('../src/services/group-order-poller');
const app = require('../src/app');
const { writeLimiter, publicDataLimiter } = require('../src/middleware/anti-scraping');

const DAY = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
// What Roblox says about whichever account is asked about.
let roblox = {};
const eligible = { member: true, payout: 'Eligible', joined: null, funds: 100000 };
const sent = [];
let sending = async () => {};
const throwIfError = (value) => { if (value instanceof Error) throw value; return value; };
RobloxGroup.isGroupMember = async () => throwIfError(await (typeof roblox.member === 'function' ? roblox.member() : roblox.member));
RobloxGroup.getPayoutEligibility = async () => roblox.payout;
RobloxGroup.getAuditLogJoinDate = async () => roblox.joined;
RobloxGroup.getGroupFunds = async () => throwIfError(roblox.funds);
RobloxGroup.getJoinRequest = async () => { throw new Error('a typed name must not look at join requests'); };
RobloxGroup.acceptJoinRequest = async () => { throw new Error('a typed name must not let anyone into the group'); };
RobloxGroup.sendPayout = async (group, id, robux) => { await sending(); sent.push([String(id), robux]); };

const http = global.fetch;
const intents = [];
global.fetch = async (url, options) => {
  assert.ok(url.startsWith('https://api.wire.mn/v1/'), 'no external HTTP');
  if (options.method === 'GET') return Response.json(intents.find((each) => url.endsWith(each.id)) || { id: 'cs', status: 'open', url: 'https://pay.wire.mn/c/cs' });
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
  const [admin] = await sql("INSERT INTO admins(username,password_hash) VALUES('t','x') RETURNING id");
  await sql("INSERT INTO seller_bots(admin_id,username,roblox_id,cookie,is_active) VALUES($1,'bot',1,'stub',true)", [admin.id]);
  await sql("INSERT INTO settings(key,value) VALUES('group_id','900') ON CONFLICT(key) DO UPDATE SET value='900'");

  const browser = () => {
    let cookie = '';
    const call = async (path, body) => {
      for (const key of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) { await writeLimiter.resetKey(key); await publicDataLimiter.resetKey(key); }
      const res = await http(base + path, {
        method: body ? 'POST' : 'GET', redirect: 'manual',
        headers: { cookie, 'user-agent': 'Mozilla/5.0 Test Browser', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
        // Every guest order carries a phone number; see the test of that rule.
        body: body ? JSON.stringify(path === '/guest/orders' ? { phoneNumber: '99112233', ...body } : body) : undefined
      });
      if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return { status: res.status, ...(await res.json().catch(() => ({}))) };
    };
    return call;
  };
  const row = async (id) => (await sql('SELECT * FROM game_passes WHERE id=$1', [id]))[0];
  // A new account each time, so no short cache answers for the previous one.
  let next = 5000;
  const meet = async (guest) => (await guest('/guest/recipient', { username: 'Kid' + (next += 1) })).user.id;
  const wirePaid = async () => {
    const raw = JSON.stringify({ id: 'evt', object: 'event', type: 'payment_intent.succeeded', data: { ...intents.at(-1), status: 'succeeded', charge: 'ch_' + intents.length } });
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', 'whsec_localfixture').update(t + '.' + raw).digest('hex');
    const res = await http(base + '/payments/wire/webhook', { method: 'POST', body: raw, headers: { 'content-type': 'application/json', 'WirePayment-Signature': `t=${t},v1=${sig}` } });
    return res.json();
  };
  const order = (id, extra = {}) => ({ recipientId: id, robuxAmount: 300, method: 'group', robux: 300, amountMnt: 8100, ...extra });
  const pay = (id) => ({ recipientId: id, confirmed: true });

  try {
    // --- the decision table ---
    const decide = async (says, robux = 300) => {
      roblox = { ...eligible, ...says };
      return checkRecipientVip(dbHelpers, String(next += 1), { robux, fresh: true, deadlineMs: 300 });
    };
    assert.equal((await decide({})).status, 'ready', 'eligible with no known join date');
    const day13 = await decide({ payout: 'PayoutRestricted', joined: ago(12.5) });
    assert.deepEqual([day13.status, day13.daysRemaining], ['waiting', 2]);
    assert.deepEqual((({ status, daysRemaining }) => [status, daysRemaining])(await decide({ payout: null, joined: ago(13.5) })), ['waiting', 1]);
    assert.equal((await decide({ joined: ago(13.5) })).status, 'ready', "Roblox's yes outranks our count");
    assert.equal((await decide({ payout: 'PayoutRestricted', joined: ago(14.1) })).status, 'restricted');
    assert.equal((await decide({ payout: null, joined: ago(14.1) })).status, 'unknown', 'the days alone promise nothing');
    assert.equal((await decide({ payout: 'PayoutRestricted' })).status, 'restricted');
    assert.equal((await decide({ member: false, payout: 'NotInGroup', joined: ago(300) })).status, 'not_member');
    assert.equal((await decide({ member: false, payout: 'Eligible' })).status, 'unknown', 'contradiction');
    assert.equal((await decide({ payout: 'NotInGroup', joined: ago(300) })).status, 'unknown', 'contradiction');
    assert.equal((await decide({ member: new Error('down') })).status, 'unknown');
    assert.equal((await decide({ member: new Promise(() => {}) })).status, 'unknown', 'timeout');
    assert.equal((await decide({ funds: 299 })).status, 'low_balance');
    assert.equal((await decide({ funds: new Error('down') })).status, 'unknown');
    assert.deepEqual(publicVip(await decide({ member: false, payout: 'NotInGroup' })), { status: 'not_member', requiredDays: 14 });

    // --- joining the group is asked for once they have paid, never before ---
    {
      const [buyer, stranger] = [browser(), browser()];
      const id = await meet(buyer);
      roblox = { ...eligible, member: false, payout: 'NotInGroup' };
      const before = await buyer('/guest/vip', { recipientId: id, robuxAmount: 300 });
      assert.equal(before.vip.status, 'not_member');
      const placed = await buyer('/guest/orders', order(id, { method: 'manual' }));
      const { id: orderId } = (await buyer('/guest/orders')).gamePasses[0];
      const paying = await buyer(`/orders/${orderId}/checkout`, pay(id));
      assert.equal(paying.status, 200, 'an outsider may pay');
      const early = await buyer(`/guest/orders/${orderId}/group`);
      assert.deepEqual([early.status, early.reason], [409, 'not_paid']);
      assert.doesNotMatch(JSON.stringify([before, placed, paying, early]), /communities/, 'nothing says where to join yet');

      for (const status of ['fulfillment_pending', 'completed']) {
        await sql('UPDATE game_passes SET status=$2 WHERE id=$1', [orderId, status]);
        const { isMember, requiredDays, groupUrl } = await buyer(`/guest/orders/${orderId}/group`);
        assert.deepEqual({ isMember, requiredDays, groupUrl }, { isMember: false, requiredDays: 14, groupUrl: 'https://www.roblox.com/communities/900' });
      }
      assert.equal((await stranger(`/guest/orders/${orderId}/group`)).status, 404, "somebody else's order");
      roblox = { ...eligible };
      const joined = await buyer(`/guest/orders/${orderId}/group`);
      assert.deepEqual([joined.isMember, joined.groupUrl], [true, null]);
      roblox = { ...eligible, member: new Error('down') };
      assert.equal((await buyer(`/guest/orders/${orderId}/group`)).status, 502);
      await sql("UPDATE game_passes SET status='refunded' WHERE id=$1", [orderId]);
      assert.equal((await buyer(`/guest/orders/${orderId}/group`)).status, 409);
      await sql('DELETE FROM game_passes WHERE id=$1', [orderId]);
    }

    // Left and came back: what was remembered of the first time is dropped.
    const back = String(next += 1);
    roblox = { ...eligible };
    assert.equal((await checkRecipientVip(dbHelpers, back, { robux: 300 })).status, 'ready');
    roblox = { ...eligible, member: false, payout: 'NotInGroup' };
    assert.equal((await checkRecipientVip(dbHelpers, back, { robux: 300 })).status, 'not_member');
    roblox = { ...eligible, payout: 'PayoutRestricted', joined: ago(1) };
    assert.deepEqual((({ status, daysRemaining }) => [status, daysRemaining])(await checkRecipientVip(dbHelpers, back, { robux: 300 })), ['waiting', 13]);

    // --- a long-standing member, bought for without signing in ---
    roblox = { ...eligible };
    const guest = browser();
    const kid = await meet(guest);
    assert.equal((await guest('/guest/vip', { recipientId: '1', robuxAmount: 300 })).status, 409, 'only for a name looked up here');
    const offer = await guest('/guest/vip', { recipientId: kid, robuxAmount: 300 });
    assert.deepEqual([offer.vip, offer.robux, offer.amountMnt], [{ status: 'ready', requiredDays: 14 }, 300, 8100]);
    const made = await guest('/guest/orders', order(kid));
    assert.equal(made.deliveryMethod, 'group');
    assert.match((await guest(`/orders/${made.orderId}/checkout`, pay(kid))).followUpLink || '', /^https:\/\/pay\.wire/);
    assert.deepEqual(sent, [], 'nothing is sent for an unpaid order');
    // Two callbacks for one payment, and the poller and an admin at the same moment.
    const answers = await Promise.all([wirePaid(), wirePaid()]);
    assert.equal(answers.filter((each) => each.applied).length, 1);
    await Promise.all([runGroupOrderSweep(dbHelpers), attemptGroupDelivery(dbHelpers, made.orderId).catch((error) => assert.equal(error.code, 'WRONG_STATUS'))]);
    assert.deepEqual(sent, [[kid, 300]], 'delivered once, to the account named, with no admin');
    assert.equal((await row(made.orderId)).status, 'completed');
    assert.equal((await guest('/guest/orders')).gamePasses[0].status, 'completed', 'the receipt stays');
    assert.deepEqual(await sql('SELECT * FROM group_memberships'), [], 'no clock is started by a typed name');
    // Another browser naming the same account: same answer, none of the orders.
    const other = browser();
    await other('/guest/recipient', { username: 'Kid' + kid });
    assert.equal((await other('/guest/vip', { recipientId: kid, robuxAmount: 300 })).vip.status, 'ready');
    assert.deepEqual((await other('/guest/orders')).gamePasses, []);

    // --- an admin's «Special багц», by username ---
    {
      const { specialsFrom, quoteTyped } = await import('../public/js/common/shop.mjs');
      const add = async (robux, price, off = 0) => (await sql('INSERT INTO packages(robux_amount,price_mnt,discount_percent) VALUES($1,$2,$3) RETURNING id', [robux, price, off]))[0].id;
      await sql('UPDATE packages SET is_active=FALSE');
      const id = await add(500, 12000);
      await add(500, 12500);
      await add(1000, 27000);
      const small = await add(50, 1400, 10);
      const listed = (await browser()('/packages')).packages;
      const specials = specialsFrom(listed);
      assert.deepEqual(specials.map((each) => [each.packageId, each.robuxAmount, each.priceMnt, each.total, each.savings]),
        [[small, 50, 1260, 1260, 0], [id, 500, 13500, 12000, 1500]], 'the cheapest per amount, and none that saves nothing');
      for (const typed of ['500', ' 500 ']) assert.equal(quoteTyped(typed, specials).total, 12000);
      assert.equal(quoteTyped('1,000', specials).packageId, undefined);
      for (const typed of ['5,00', '', '49', null]) assert.equal(quoteTyped(typed, specials), null);

      // What the page works out is what the server charges, discounts included.
      const GamePassController = require('../src/controllers/gamepass-controller');
      const [loyal] = await sql("INSERT INTO users(username) VALUES('Loyal') RETURNING id");
      await sql(`INSERT INTO settings(key,value) VALUES('level_thresholds','[{"level":1,"threshold":0,"discountPercent":3}]') ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
      const odd = await add(777, 18881, 7);
      const shop = new GamePassController(dbHelpers, {});
      const { amountMnt, levelDiscountPercent } = await shop.quotePackage(loyal.id, odd);
      assert.equal(specialsFrom((await sql('SELECT * FROM packages WHERE id=$1', [odd])).map((p) => ({ id: p.id, robuxAmount: p.robux_amount, priceMnt: p.price_mnt, discountPercent: Number(p.discount_percent) })), levelDiscountPercent)[0].total, amountMnt);
      await sql("DELETE FROM settings WHERE key='level_thresholds'");

      const buyer = browser();
      const to = await meet(buyer);
      const ask = (extra) => buyer('/guest/vip', { recipientId: to, ...extra });
      assert.deepEqual((({ robux, amountMnt: mnt }) => [robux, mnt])(await ask({ packageId: id })), [500, 12000]);
      assert.equal((await ask({ robuxAmount: 500 })).amountMnt, 13500);
      for (const bad of [{ packageId: id, robuxAmount: 500 }, { packageId: 'x' }, {}]) assert.equal((await ask(bad)).status, 400);
      const special = (extra = {}) => ({ recipientId: to, packageId: id, method: 'group', robux: 500, amountMnt: 12000, ...extra });
      assert.equal((await buyer('/guest/orders', special({ amountMnt: 1 }))).reason, 'price_changed');
      const bought = await buyer('/guest/orders', special());
      assert.deepEqual([bought.amountMnt, bought.deliveredRobux, bought.deliveryMethod], [12000, 500, 'group']);
      // On its way: asking for the same package again is the same order.
      await sql("UPDATE game_passes SET status='fulfillment_processing' WHERE id=$1", [bought.orderId]);
      assert.equal((await buyer('/guest/orders', special())).orderId, bought.orderId);
      await sql("UPDATE game_passes SET status='cancelled' WHERE id=$1", [bought.orderId]);
      await sql('UPDATE packages SET is_active=FALSE');
      const ended = await buyer('/guest/orders', special());
      assert.equal(ended.status, 400, 'switched off while they were deciding');
      assert.match(ended.error, /дууссан/);
      assert.equal((await ask({ packageId: id })).status, 400);
    }

    // --- not eligible: automatic cannot be had by asking for it ---
    roblox = { ...eligible, payout: 'PayoutRestricted', joined: ago(200) };
    const refused = browser();
    const no = await meet(refused);
    const denied = await refused('/guest/orders', order(no));
    assert.deepEqual([denied.status, denied.reason, denied.vip.status], [409, 'guest_vip_changed', 'restricted']);
    assert.deepEqual((await refused('/guest/orders')).gamePasses, []);
    assert.equal((await refused('/guest/orders', order(no, { method: 'manual' }))).deliveryMethod, 'manual');

    // --- changed between the review and the payment ---
    roblox = { ...eligible };
    const changed = browser();
    const maybe = await meet(changed);
    const held = await changed('/guest/orders', order(maybe));
    roblox = { ...eligible, payout: null };
    const invoices = intents.length;
    const stopped = await changed(`/orders/${held.orderId}/checkout`, pay(maybe));
    assert.deepEqual([stopped.status, stopped.reason, stopped.vip.status], [409, 'guest_vip_changed', 'unknown']);
    assert.equal(intents.length, invoices, 'no invoice');
    assert.equal((await row(held.orderId)).delivery_method, 'group', 'never moved without asking');
    assert.equal((await other(`/guest/orders/${held.orderId}/operator`, { confirmed: true })).status, 404);
    assert.equal((await changed(`/guest/orders/${held.orderId}/operator`, {})).status, 400);
    assert.equal((await changed(`/guest/orders/${held.orderId}/operator`, { confirmed: true })).deliveryMethod, 'manual');
    assert.match((await changed(`/orders/${held.orderId}/checkout`, pay(maybe))).followUpLink || '', /^https/);
    await wirePaid();
    assert.deepEqual([(await row(held.orderId)).status, sent.length], ['fulfillment_pending', 1], 'an admin delivers it');

    // --- admin orders by username switched off: VIP, fruit and open orders go on ---
    const { setMethodEnabled } = require('../src/services/delivery-methods');
    roblox = { ...eligible };
    const shut = browser();
    const vipKid = await meet(shut);
    const vipOrder = await shut('/guest/orders', order(vipKid));
    const early = browser();
    const earlyKid = await meet(early);
    const earlyOrder = await early('/guest/orders', order(earlyKid, { method: 'manual' }));
    assert.equal((await shut('/payments/methods')).guestManual, true);
    await setMethodEnabled(dbHelpers, 'guestManual', false);
    assert.equal((await shut('/payments/methods')).guestManual, false);
    roblox = { ...eligible, payout: 'PayoutRestricted', joined: ago(200) };
    assert.equal((await shut('/guest/vip', { recipientId: vipKid, robuxAmount: 300 })).guestManual, false);
    const closed = browser();
    const closedKid = await meet(closed);
    const turnedAway = await closed('/guest/orders', order(closedKid, { method: 'manual' }));
    assert.deepEqual([turnedAway.status, turnedAway.reason], [403, 'manual_disabled']);
    assert.deepEqual((await closed('/guest/orders')).gamePasses, []);
    const noWayRound = await shut(`/guest/orders/${vipOrder.orderId}/operator`, { confirmed: true });
    assert.deepEqual([noWayRound.status, noWayRound.reason, (await row(vipOrder.orderId)).delivery_method], [403, 'manual_disabled', 'group']);
    assert.equal((await closed('/guest/orders', { recipientId: closedKid, fruitId: (await import('../public/js/common/shop.mjs')).fruits[0].id })).deliveryMethod, 'fruit');
    assert.match((await early(`/orders/${earlyOrder.orderId}/checkout`, pay(earlyKid))).followUpLink || '', /^https/, 'an order they already have can be paid');
    roblox = { ...eligible };
    assert.match((await shut(`/orders/${vipOrder.orderId}/checkout`, pay(vipKid))).followUpLink || '', /^https/, 'VIP is not affected');
    await setMethodEnabled(dbHelpers, 'guestManual', true);

    // --- changed after the payment: kept, explained, and sent when it can be ---
    roblox = { ...eligible };
    const late = browser();
    const lateId = await meet(late);
    const paidOrder = await late('/guest/orders', order(lateId));
    await late(`/orders/${paidOrder.orderId}/checkout`, pay(lateId));
    roblox = { ...eligible, payout: 'PayoutRestricted' };
    assert.equal((await wirePaid()).applied, true);
    assert.deepEqual([(await row(paidOrder.orderId)).status, (await row(paidOrder.orderId)).delivery_hold, sent.length],
      ['fulfillment_pending', 'payout_restricted', 1]);
    assert.equal((await late(`/guest/orders/${paidOrder.orderId}/operator`, { confirmed: true })).status, 409, 'paid orders are the admin\'s to move');
    roblox = { ...eligible };
    await runGroupOrderSweep(dbHelpers);
    assert.deepEqual([(await row(paidOrder.orderId)).status, (await row(paidOrder.orderId)).delivery_hold, sent.at(-1)], ['completed', null, [lateId, 300]]);

    // --- an unclear payout is never followed by a second one, by anyone ---
    const [{ id: guestRow }] = await sql('SELECT user_id AS id FROM game_passes WHERE id=$1', [paidOrder.orderId]);
    const insert = async () => (await sql(`INSERT INTO game_passes(user_id,name,price,delivered_robux,status,amount_mnt,payment_reference,delivery_method)
      VALUES($1,'t',400,400,'fulfillment_pending',1,'RBX-' || floor(random()*1e6),'group') RETURNING id`, [guestRow]))[0].id;
    const unclear = await insert();
    sending = async () => { throw new Error('socket hang up'); };
    await assert.rejects(attemptGroupDelivery(dbHelpers, unclear));
    sending = async () => {};
    await runGroupOrderSweep(dbHelpers);
    const take = (id) => new Promise((resolve, reject) => dbHelpers.switchGroupOrderToManual(id, ['fulfillment_pending'], (e, r) => (e ? reject(e) : resolve(r.changes))));
    assert.equal(await take(unclear), 0, 'not even by hand, until it is resolved');
    assert.deepEqual([(await row(unclear)).status, sent.length], ['fulfillment_processing', 2]);

    // An admin takes a waiting order over while Roblox is being asked about it.
    const taken = await insert();
    roblox = { ...eligible, member: () => take(taken).then(() => true) };
    assert.equal((await attemptGroupDelivery(dbHelpers, taken)).delivered, false);
    assert.deepEqual([(await row(taken)).status, (await row(taken)).delivery_method, sent.length], ['fulfillment_pending', 'manual', 2]);

    console.log('guest-vip-test passed');
  } finally { server.close(); }
  process.exit(0);
}
run().catch((error) => { console.error(error); process.exit(1); });

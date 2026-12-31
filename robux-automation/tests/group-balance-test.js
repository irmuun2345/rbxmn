// VIP is never sold beyond what the group can send: its balance, less what is
// already paid for and waiting. Real (in-memory) database; Roblox is stubbed.
Object.assign(process.env, { DATABASE_URL: '', PGLITE_PATH: '', SESSION_SECRET: 'x'.repeat(40) });
const assert = require('node:assert/strict');
const axios = require('axios');
const RobloxGroup = require('../src/services/roblox-group');
const { db, ...rest } = require('../src/models/db');
const dbHelpers = rest.dbHelpers || rest;
const { vipCapacity, overCapacityMessage, forgetFunds } = require('../src/services/group-balance');
const { loadBuyerContext } = require('../src/services/buyer-context');
const GroupController = require('../src/controllers/group-controller');
const PaymentController = require('../src/controllers/payment-controller');

const GROUP = '900';
let funds = 1000;
let reads = 0;

(async () => {
  axios.post = async () => { throw new Error('reading the balance must never POST'); };
  RobloxGroup.getGroupFunds = async () => {
    reads += 1;
    if (funds instanceof Error) throw funds;
    return funds;
  };
  RobloxGroup.isGroupMember = async () => true;
  RobloxGroup.getPayoutEligibility = async () => 'Eligible';
  RobloxGroup.getAuditLogJoinDate = async () => null;

  await db.ready();
  const q = async (sql, params) => (await db.client.query(sql, params)).rows;
  const [admin] = await q("INSERT INTO admins(username,password_hash) VALUES('a','x') RETURNING id");
  const [user] = await q("INSERT INTO users(username,roblox_id) VALUES('buyer','555') RETURNING id");
  await q("INSERT INTO seller_bots(admin_id,username,roblox_id,cookie,is_active) VALUES($1,'bot',1,'stub',true)", [admin.id]);
  await q("INSERT INTO settings(key,value) VALUES('group_id',$1) ON CONFLICT(key) DO UPDATE SET value=$1", [GROUP]);
  const order = async (status, method, robux) => (await q(
    `INSERT INTO game_passes(user_id,name,price,delivered_robux,status,delivery_method,amount_mnt)
     VALUES($1,'t',$2,$2,$3,$4,1000) RETURNING *`, [user.id, robux, status, method]
  ))[0];

  // --- only VIP orders that are paid and unsent count ---
  await order('fulfillment_pending', 'group', 200);
  await order('payment_approved', 'group', 100);
  for (const [status, method] of [
    ['awaiting_payment', 'group'], ['completed', 'group'], ['fulfillment_processing', 'group'],
    ['failed', 'group'], ['fulfillment_pending', 'gamepass'], ['fulfillment_pending', 'robux_send']
  ]) await order(status, method, 5000);
  assert.equal(await vipCapacity(dbHelpers, GROUP), 700);
  const { db: context } = await loadBuyerContext(dbHelpers, user.id);
  assert.equal(await vipCapacity(context, GROUP), 700, 'the one-trip snapshot counts the same');

  // --- the balance is remembered briefly, and re-read before taking money ---
  assert.equal(reads, 1);
  funds = 500;
  assert.equal(await vipCapacity(dbHelpers, GROUP), 700);
  assert.equal(await vipCapacity(dbHelpers, GROUP, { fresh: true }), 200);

  // --- wording ---
  assert.equal(overCapacityMessage(200, 200), null);
  assert.equal(overCapacityMessage(999999, null), null, 'an unknown balance never blocks a sale');
  assert.match(overCapacityMessage(5000, 1299), /1,200 Robux/);
  assert.match(overCapacityMessage(100, 40), /дууссан/);

  // --- what the storefront is told ---
  const { methods } = await new Promise((resolve, reject) => {
    new GroupController(dbHelpers).getFulfillmentRoute(
      { session: { userId: user.id } }, { json: resolve, status: () => ({ json: reject }) }
    );
  });
  assert.equal(methods.group.eligible, true);
  assert.equal(methods.group.maxRobux, 200);

  // --- the last check before payment ---
  const gate = (o) => new PaymentController(dbHelpers).groupGateBeforePayment(o);
  const methodOf = async (id) => (await q('SELECT delivery_method FROM game_passes WHERE id=$1', [id]))[0].delivery_method;
  assert.deepEqual(await gate(await order('awaiting_payment', 'group', 200)), {});
  assert.match((await gate(await order('awaiting_payment', 'group', 300))).overCapacity, /200 Robux/);
  const small = await order('awaiting_payment', 'gamepass', 200);
  await gate(small);
  assert.equal(await methodOf(small.id), 'group', 'still moved to VIP when it fits');
  const large = await order('awaiting_payment', 'gamepass', 300);
  assert.deepEqual(await gate(large), {}, 'other methods stay on sale');
  assert.equal(await methodOf(large.id), 'gamepass');

  // --- not in the group: everyone pays first, only a VIP order cannot go ahead ---
  RobloxGroup.isGroupMember = async () => false;
  RobloxGroup.getPayoutEligibility = async () => 'NotInGroup';
  for (const method of ['gamepass', 'robux_send', 'manual']) {
    const outsider = await order('awaiting_payment', method, 100);
    assert.deepEqual(await gate(outsider), {}, method);
    assert.equal(await methodOf(outsider.id), method);
  }
  assert.deepEqual(await gate(await order('awaiting_payment', 'group', 100)), { vipClosed: true });
  RobloxGroup.isGroupMember = async () => true;
  RobloxGroup.getPayoutEligibility = async () => 'Eligible';

  // --- Roblox not answering must not stop sales ---
  funds = new Error('down');
  assert.deepEqual(await gate(await order('awaiting_payment', 'group', 300)), {});
  forgetFunds(GROUP);
  assert.equal(await vipCapacity(dbHelpers, GROUP), null);

  console.log('Group balance: VIP is never sold beyond what the group can send.');
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });

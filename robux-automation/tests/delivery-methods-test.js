// The admin switches for Game Pass and Robux Send. Local database only.
Object.assign(process.env, { DATABASE_URL: '', PGLITE_PATH: '', NODE_ENV: 'test' });
delete process.env.GAMEPASS_ROUTE_ENABLED;
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { db, dbHelpers, driver } = require('../src/models/db');
const { getMethodSwitches } = require('../src/services/delivery-methods');
const GamePassController = require('../src/controllers/gamepass-controller');
const GroupController = require('../src/controllers/group-controller');
assert.equal(driver, 'pglite');

function capture() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

async function run() {
  await db.ready();
  const { rows: [user] } = await db.client.query(
    "INSERT INTO users(username, roblox_id) VALUES ('Buyer', 555) RETURNING id"
  );
  await db.client.query(
    "INSERT INTO phone_links(user_id, phone_number) VALUES ($1, '99112233')", [user.id]
  ).catch(() => {});

  // Untouched switches keep today's behaviour.
  assert.deepEqual(await getMethodSwitches(dbHelpers), { gamepass: false, robuxSend: true, guestManual: true });
  process.env.GAMEPASS_ROUTE_ENABLED = '1';
  assert.deepEqual(await getMethodSwitches(dbHelpers), { gamepass: true, robuxSend: true, guestManual: true });

  const app = express();
  app.use(express.json(), (req, res, next) => {
    req.session = { adminId: Number(req.get('operator')) || undefined };
    next();
  });
  const handlers = new Proxy({}, { get: () => (req, res) => res.sendStatus(501) });
  require('../src/routes/admin/catalog')(app, { adminController: handlers }, {
    dbHelpers, requireAdminAuth: (req, res, next) => (req.session.adminId ? next() : res.sendStatus(401))
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/admin/delivery-methods`;
  const put = async (method, enabled, operator = '7') => (await fetch(`${base}/${method}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', operator },
    body: JSON.stringify({ enabled })
  })).status;

  try {
    assert.equal(await put('robuxSend', false, ''), 401, 'only an admin can switch a method');
    assert.equal((await fetch(base)).status, 401);
    assert.equal(await put('group', false), 404);
    assert.equal(await put('constructor', false), 404);
    assert.equal(await put('robuxSend', 'false'), 400, 'a string is not a switch position');
    assert.deepEqual(await getMethodSwitches(dbHelpers), { gamepass: true, robuxSend: true, guestManual: true });

    // The dashboard wins over the environment, in both directions.
    assert.equal(await put('gamepass', false), 200);
    assert.equal(await put('robuxSend', false), 200);
    assert.deepEqual(await getMethodSwitches(dbHelpers), { gamepass: false, robuxSend: false, guestManual: true });
    const listed = await (await fetch(base, { headers: { operator: '7' } })).json();
    assert.deepEqual(listed.methods, { gamepass: false, robuxSend: false, guestManual: true });
    assert.equal(listed.botReady, false);

    // Hidden from the picker, and refused if asked for directly.
    const session = { userId: user.id, authorizedUniverseIds: ['1'] };
    const orders = new GamePassController(dbHelpers, {});
    const eligibility = async () => {
      const res = capture();
      await new GroupController(dbHelpers).getFulfillmentRoute({ session }, res);
      return res.body;
    };
    let view = await eligibility();
    assert.equal(view.methods.gamepass.disabled, true);
    assert.equal(view.methods.robuxSend.disabled, true);
    assert.equal(view.methods.robuxSend.available, false);

    const body = { robuxAmount: 100, universeId: '1' };
    for (const [create, reason] of [
      ['createRobuxSendOrder', 'robux_send_disabled'], ['createGamePass', 'gamepass_route_disabled'],
      ['createManualOrder', 'manual_disabled']
    ]) {
      const res = capture();
      await orders[create]({ body, session }, res);
      assert.equal(res.statusCode, 403, create);
      assert.equal(res.body.reason, reason);
    }

    delete process.env.GAMEPASS_ROUTE_ENABLED;
    assert.equal(await put('gamepass', true), 200);
    assert.equal(await put('robuxSend', true), 200);
    view = await eligibility();
    assert.equal(view.methods.gamepass.available, true, 'the switch opens Game Pass without the env flag');
    assert.equal(view.methods.robuxSend.disabled, false);
    const res = capture();
    await orders.createRobuxSendOrder({ body, session }, res);
    assert.notEqual(res.body.reason, 'robux_send_disabled');

    const { rows: audit } = await db.client.query("SELECT details FROM audit_log WHERE action = 'setting.updated'");
    assert.equal(audit.length, 4, 'every switch is audited');

    // A switch that cannot be read counts as off.
    const broken = { getSetting: (key, callback) => callback(new Error('down')) };
    assert.deepEqual(await getMethodSwitches(broken), { gamepass: false, robuxSend: false, guestManual: false });
  } finally {
    server.close();
  }
  console.log('Delivery method switch tests passed');
}

run().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });

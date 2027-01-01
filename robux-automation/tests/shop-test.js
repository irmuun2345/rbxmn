// No external calls. Exercise real catalog prices, order persistence,
// payment application and the operator handoff against a fresh ledger.
Object.assign(process.env,{NODE_ENV:'test', GAMEPASS_ROUTE_ENABLED:'1',DATABASE_URL:'',PGLITE_PATH:'',MESSENGER_URL:'https://m.me/test'});
const assert = require('node:assert/strict');
const {promisify} = require('node:util');
const {db,dbHelpers,driver} = require('../src/models/db');
const GamePassController = require('../src/controllers/gamepass-controller');
const admin = require('../src/controllers/admin/orders');
const {applyConfirmedPayment} = require('../src/services/payments');
const {attemptGroupDelivery} = require('../src/services/group-delivery');
const orders = require('../src/services/orders');
assert.equal(driver,'pglite');

function response() {
  return {code:200,status(code){this.code=code;return this;},json(body){this.body=body;}};
}

async function run() {
  const {quoteRobux,parseAmount,fruits,fruitContact,maxRobux} = await import('../public/js/common/shop.mjs');
  assert.equal(fruitContact,'https://www.facebook.com/CyraphCreativeStudios');
  // The Facebook page can be down, so every link to it has our email beside it.
  const fs=require('fs'),publicDir=require('path').join(__dirname,'../public');
  for(const file of fs.readdirSync(publicDir).filter(name=>name.endsWith('.html')))
    for(const line of fs.readFileSync(publicDir+'/'+file,'utf8').split('\n').filter(text=>text.includes('href="'+fruitContact)))
      assert.ok(line.split('href="'+fruitContact).slice(1).every(rest=>rest.slice(0,160).includes('mailto:support@rbx.mn')),file+': '+line.trim());
  // The same for plain text that tells a buyer to send their code to Facebook.
  const root=require('path').join(__dirname,'..');
  for(const dir of ['public','web','src']) for(const file of fs.readdirSync(root+'/'+dir,{recursive:true}).map(String))
    if(/\.(html|m?js|ts|svelte)$/.test(file)&&!file.startsWith('dist'))
      assert.doesNotMatch(fs.readFileSync(root+'/'+dir+'/'+file,'utf8'),/Facebook хуудсанд илгээ/,dir+'/'+file+' tells buyers only about Facebook');
  assert.equal(fruits.length,36);
  assert.equal(new Set(fruits.map(f=>f.id)).size,36);
  assert.deepEqual(fruits.map(f=>quoteRobux(f.amount).total),[
    102000,81600,81600,75600,64800,64800,55080,54000,52380,51840,
    50760,50760,49680,48600,47520,45360,43200,43200,41040,38880,
    37800,35640,28080,25920,21600,20520,8208,5280,
    36720,32400,27540,23760,21060,18360,5700,11880
  ]);
  assert.equal(parseAmount('3,001'),3001);
  for (const invalid of ['','1e3','-221','123.1','1,2','99','3000.00']) assert.equal(parseAmount(invalid),null);
  await db.ready();
  const shop = new GamePassController(dbHelpers,{});
  const {rows:[user]} = await db.client.query("INSERT INTO users(username) VALUES ('ShopTest') RETURNING id");
  const userId=user.id;
  const order = async (body, method='createFruitOrder')=>{
    const res=response();
    await shop[method]({session:{userId},body},res);
    return res;
  };
  assert.equal((await order({fruitId:'dragon'})).code,403);
  await promisify(dbHelpers.linkPhoneNumber)('00000000',userId);
  for (const [amount, expected] of [[100,3000],[199,5970],[200,5700],[201,5729],[299,8522],[300,8100],
    [910,24570],[2999,80973],[3000,76500],[3001,76526],[5001,127526]]) {
    assert.equal(quoteRobux(amount).total,expected);
    assert.equal((await shop.quotePackage(userId,undefined,amount)).amountMnt,expected);
  }
  for (const amount of [null,'910',true,[200],99,100.1,maxRobux+1]) {
    assert.equal((await order({robuxAmount:amount},'createManualOrder')).code,400);
  }
  assert.equal((await order({packageId:1,robuxAmount:910},'createManualOrder')).code,400);
  assert.equal((await order({fruitId:'fake'})).code,400);
  assert.equal((await order({fruitId:'dragon',robuxAmount:100})).code,400);
  const fruit=await order({fruitId:'dragon',amountMnt:1,productName:'Bomb',deliveredRobux:4000});
  assert.equal(fruit.code,200);
  const {orderId,paymentReference} = fruit.body;
  assert.equal(fruit.body.amountMnt,102000);
  assert.equal(fruit.body.productName,'Permanent Dragon');
  const existing=(await order({fruitId:'bomb'})).body;
  assert.equal(existing.orderId,orderId);
  assert.equal(existing.productName,'Permanent Dragon');
  const row=()=>orders.getOrder(dbHelpers,orderId);
  assert.equal((await row()).price,0);
  const deliver=async()=>{
    const res=response();
    await admin.markOrderPurchased.call({...admin,dbHelpers},{session:{adminId:5},params:{id:orderId}},res);
    return res.code;
  };
  assert.equal(await deliver(),409);
  const confirm=(amountMnt,id)=>applyConfirmedPayment(dbHelpers,{provider:'test',providerPaymentId:id,amountMnt,reference:paymentReference});
  assert.equal((await confirm(5280,'short')).reason,'UNDERPAID');
  assert.equal((await confirm(102000,'paid')).applied,true);
  assert.equal((await confirm(102000,'paid')).applied,false);
  assert.equal((await row()).status,'fulfillment_pending');
  await assert.rejects(attemptGroupDelivery(dbHelpers,orderId),{code:'WRONG_METHOD'});
  assert.equal(await deliver(),200);
  assert.equal(await deliver(),409);
  assert.equal((await row()).status,'completed');
  assert.equal(await promisify(dbHelpers.getFirstCompletedOrderAt)(userId),null);
  assert.equal(await promisify(dbHelpers.getUserPurchasedTotal)(userId),0);
  const topup = await order({robuxAmount:910,amountMnt:1,discountPercent:100},'createManualOrder');
  assert.equal(topup.code,200);
  assert.equal(topup.body.amountMnt,24570);
  assert.equal(topup.body.requestedRobux,910);
  const sales = async query => {
    const result=response();
    await admin.getSalesSearch.call({dbHelpers},{query},result);
    assert.equal(result.code,200);
    return result.body;
  };
  assert.equal((await sales({product:'robux'})).totals.orders,0);
  const receipt = await sales({search:paymentReference});
  assert.equal(receipt.sales[0].productName,'Permanent Dragon');
  assert.deepEqual((await sales({search:'DRAGON',product:'fruit'})).totals,
    {orders:1,fruits:1,robux:0,mnt:102000});
  const paidTopup = await applyConfirmedPayment(dbHelpers,{provider:'test',providerPaymentId:'topup',
    amountMnt:24570,reference:topup.body.paymentReference});
  assert.equal(paidTopup.applied,true);
  const done=response();
  await admin.markOrderPurchased.call({...admin,dbHelpers},{session:{adminId:5},params:{id:topup.body.orderId}},done);
  assert.equal(done.code,200);
  assert.deepEqual((await sales({product:'robux'})).totals,{orders:1,fruits:0,robux:910,mnt:24570});
  assert.deepEqual((await sales({limit:1})).totals,{orders:2,fruits:1,robux:910,mnt:126570});
  console.log('All 36 fruit prices, tier boundaries, exact order, replay and operator delivery passed');
}
run().catch(error=>{console.error(error);process.exit(1);}).finally(()=>db.client.close());

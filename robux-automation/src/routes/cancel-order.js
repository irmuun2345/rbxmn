// The buyer calls off an order they have not paid for.
const { promisify } = require('node:util');
const { requireBuyer } = require('./guards');
const { buyerOf } = require('../services/guest-buyer');
const { noStore, writeLimiter } = require('../middleware/anti-scraping');
const orders = require('../services/orders');
const wire = require('../services/wire');
const { ORDER_STATUS: S } = require('../services/order-status');

function refuse(status, message) {
  throw Object.assign(new Error(message), { cancelStatus: status });
}

async function cancel(tx, req) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) refuse(400, 'Захиалгын дугаар буруу байна.');
  const order = await orders.getOrder(tx, id);
  const buyer = order && await buyerOf(tx, req, order);
  if (!buyer) refuse(404, 'Захиалга олдсонгүй.');
  if (order.status === S.CANCELLED) return;

  const reference = order.payment_reference;
  if (reference && await promisify(tx.hasPaymentFor)(reference))
    refuse(409, 'Энэ захиалгад төлбөр орсон байна. Админтай холбогдоно уу.');
  // Taken first: a payment confirmed meanwhile waits for this row, and a
  // failure below puts the order back as it was.
  if (!await orders.markCancelled(tx, id))
    refuse(409, 'Төлбөр төлөгдсөн эсвэл шалгагдаж байгаа тул цуцлах боломжгүй.');
  if (reference && !await wire.closeInvoice(tx, reference))
    refuse(409, 'Төлбөр хийгдэж байгаа тул цуцлах боломжгүй. Түр хүлээгээд төлөвөө шинэчилнэ үү.');

  await promisify(tx.reverseReferralEarning)(id);
  await promisify(tx.appendAuditLog)({
    actorType: 'user', actorId: order.user_id, actorName: buyer.username,
    action: 'order.cancelled', entityType: 'order', entityId: id,
    details: { method: order.delivery_method, amountMnt: order.amount_mnt }
  });
}

module.exports = function registerCancelOrder(app, controllers, { dbHelpers }) {
  app.post('/orders/:id/cancel', writeLimiter, requireBuyer, noStore, async (req, res) => {
    if (!req.is('application/json') || req.body?.confirmed !== true ||
        (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin'))
      return res.status(400).json({ success: false, error: 'Үйлдлээ баталгаажуулна уу.' });
    try {
      await dbHelpers.withPaymentTransaction((tx) => cancel(tx, req));
      res.json({ success: true, status: S.CANCELLED });
    } catch (error) {
      if (!error.cancelStatus) console.error('Cancelling an order failed:', error.message);
      res.status(error.cancelStatus || 502).json({ success: false,
        error: error.cancelStatus ? error.message : 'Захиалгыг цуцалж чадсангүй. Түр хүлээгээд дахин оролдоно уу.' });
    }
  });
};

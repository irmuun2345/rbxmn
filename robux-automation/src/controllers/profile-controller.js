const { mayHaveOrders } = require('../services/guest-buyer');
const { computeLevel, parseThresholds } = require('../services/levels');
const { ORDER_STATUS } = require('../services/order-status');
const { loadBuyerContext } = require('../services/buyer-context');

// The signed-in customer's own view of their account.
//
// Routes should say what
// is reachable and who may reach it; what a response contains belongs here.
class ProfileController {
  constructor(dbHelpers) {
    this.dbHelpers = dbHelpers;
  }

  // Promisified wrapper for the callback-style repository helpers.
  #query(method, ...args) {
    return new Promise((resolve, reject) => {
      this.dbHelpers[method](...args, (error, result) => (error ? reject(error) : resolve(result)));
    });
  }

  async getProfile(req, res) {
    try {
      const userId = req.session.userId;

      const [{ user, phone, settings }, gamePasses] = await Promise.all([
        loadBuyerContext(this.dbHelpers, userId),
        this.#query('getGamePassesByUserId', userId)
      ]);
      if (!user) {
        return res.status(404).json({ success: false, error: 'User not found' });
      }

      // The level is always computed here, from actual purchased orders, never
      // from anything the client sends — that is what keeps it un-fakeable.
      const totalPurchasedRobux = gamePasses
        .filter((order) => order.status === ORDER_STATUS.COMPLETED)
        .reduce((total, order) => total + Number(order.price || 0), 0);
      const levelInfo = computeLevel(totalPurchasedRobux, parseThresholds(settings.level_thresholds));

      res.json({
        success: true,
        user: {
          id: user.id,
          username: user.username,
          robloxId: user.roblox_id,
          createdAt: user.created_at
        },
        // This browser has also ordered by username alone.
        guest: mayHaveOrders(req),
        phoneLinked: Boolean(phone),
        // The admin's note on why a payout is waiting is not for the buyer.
        gamePasses: gamePasses.map(({ delivery_hold: _hold, ...order }) => order),
        level: { totalPurchasedRobux, ...levelInfo }
      });
    } catch (error) {
      console.error('Get profile error:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve profile' });
    }
  }
}

module.exports = ProfileController;

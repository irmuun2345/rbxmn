const { checkEligibility, checkPurchaseUnlock } = require('../services/group-eligibility');
const { admitUserJoinRequest } = require('../services/group-delivery');
const { isGamePassRouteEnabled } = require('../services/gamepass-route');
const { messengerUrl, contactUrl } = require('../services/manual-route');
const robuxSend = require('../services/robux-send');

// Where a buyer goes when the group payout cannot serve them yet. The Game
// Pass route while it is open; otherwise the manual Messenger route, which
// has no precondition at all — see services/manual-route.js.
function fallbackRoute() {
  return isGamePassRouteEnabled() ? 'gamepass' : 'manual';
}

// The buyer-facing side of the membership clock. Its whole reason for
// existing is that the 14-day requirement is unsatisfiable on demand: someone
// who joins the group at checkout still cannot be paid out for two weeks. So
// buyers need a way to join — and start the clock — well before they order,
// and a way to see how much longer they have to wait.
class GroupController {
  constructor(dbHelpers) {
    this.dbHelpers = dbHelpers;
  }

  getSettingValue(key) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getSetting(key, (error, row) => (error ? reject(error) : resolve(row?.value || '')));
    });
  }

  getUser(userId) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getUserById(userId, (error, row) => (error ? reject(error) : resolve(row)));
    });
  }

  // Whether the Gamepass fallback can actually run for this session, and
  // whether the buyer still has a choice to make. One authorized experience
  // means no choice at all — the server picks it — so the client should not
  // render a selector for it.
  describeGamepassAvailability(req) {
    // Closed at the platform's end, not ours — see services/gamepass-route.js.
    // Reported as an explicit state rather than an empty universe list, because
    // "you granted us no experience" and "this route no longer exists" need
    // different things from the buyer.
    if (!isGamePassRouteEnabled()) {
      return {
        available: false,
        needsUniverseChoice: false,
        universeIds: [],
        disabled: true
      };
    }

    const universeIds = (req.session.authorizedUniverseIds || []).map(String);
    return {
      available: universeIds.length > 0,
      needsUniverseChoice: universeIds.length > 1,
      universeIds
    };
  }

  // GET /group/membership — checks Roblox live and returns the countdown.
  // Also the call that starts the clock for someone who joined on their own,
  // since checkEligibility records a membership it hasn't seen before.
  async getMembership(req, res) {
    try {
      const groupId = await this.getSettingValue('group_id');
      if (!groupId) {
        return res.status(503).json({
          success: false,
          error: 'Үйлчилгээ түр хугацаанд боломжгүй байна. Дэмжлэгтэй холбогдоно уу.'
        });
      }

      const user = await this.getUser(req.session.userId);
      if (!user) {
        return res.status(404).json({ success: false, error: 'Хэрэглэгч олдсонгүй.' });
      }

      // A buyer who just pressed "join" on Roblox has a pending request, not a
      // membership. Accept it now, so the 14-day clock starts this minute
      // rather than whenever a group order happens to get polled.
      await admitUserJoinRequest(this.dbHelpers, user, groupId);

      const eligibility = await checkEligibility(this.dbHelpers, user, groupId);

      // The URL is only handed to someone who still needs it: a buyer who is
      // not a member yet and is being asked to join.
      res.json({
        success: true,
        isMember: eligibility.isMember,
        eligible: eligibility.eligible,
        requiredDays: eligibility.requiredDays,
        daysRemaining: eligibility.daysRemaining,
        groupUrl: eligibility.isMember ? null : `https://www.roblox.com/communities/${groupId}`
      });
    } catch (error) {
      console.error('Get group membership error:', error);
      res.status(502).json({
        success: false,
        error: 'Аккаунтын төлөв шалгаж чадсангүй. Дахин оролдоно уу.'
      });
    }
  }

  // The three named methods the storefront offers, and what each needs.
  //
  //   gamepass  — Энгийн цэнэглэлт
  //   group     — Шууд цэнэглэлт: always shown, but greyed out for new
  //               accounts until their first delivered order is 14 days old
  //               (`newUser`), then locked with a countdown until the group
  //               membership clock matures
  //   robuxSend — Админтай холбогдож шууд цэнэглэх (Robux Send): bot sends to
  //               a friend, capped
  //
  // Robux Send's friend check is not done here (it costs a Roblox call per
  // page load); the client asks /robux-send/status when the buyer picks it.
  async describeMethods(req, user) {
    const gamepass = this.describeGamepassAvailability(req);

    const [purchase, groupId, usage, bot] = await Promise.all([
      checkPurchaseUnlock(this.dbHelpers, user.id),
      this.getSettingValue('group_id'),
      robuxSend.getUsage(this.dbHelpers, user.id),
      new Promise((resolve, reject) => {
        this.dbHelpers.getActiveSellerBot((error, row) => (error ? reject(error) : resolve(row)));
      })
    ]);

    let group = { visible: false };
    let eligibility = null;
    if (groupId && !purchase.unlocked) {
      // No Roblox call: nothing about the group matters until this opens.
      group = {
        visible: true,
        eligible: false,
        newUser: true,
        hasPurchase: purchase.hasPurchase,
        requiredDays: purchase.requiredDays,
        purchaseDaysRemaining: purchase.daysRemaining
      };
    } else if (groupId) {
      try {
        await admitUserJoinRequest(this.dbHelpers, user, groupId);
        eligibility = await checkEligibility(this.dbHelpers, user, groupId);
        group = {
          visible: true,
          eligible: eligibility.eligible,
          isMember: eligibility.isMember,
          requiredDays: eligibility.requiredDays,
          daysRemaining: eligibility.daysRemaining,
          groupUrl: `https://www.roblox.com/groups/${groupId}`
        };
      } catch (error) {
        console.error('Group eligibility check failed:', error.message);
        group = { visible: true, eligible: false, error: true, groupUrl: `https://www.roblox.com/groups/${groupId}` };
      }
    }

    return {
      eligibility,
      methods: {
        gamepass: { ...gamepass, available: gamepass.available && !gamepass.disabled },
        group,
        robuxSend: {
          available: Boolean(bot?.cookie) && usage.available >= 10,
          maxPerOrder: usage.limits.maxPerOrder,
          buyerRemaining: usage.buyerRemaining,
          orderLimit: usage.available,
          botProfileUrl: robuxSend.botProfileUrl(bot),
          botUsername: bot?.username || null
        }
      }
    };
  }

  // GET /order/eligibility — which fulfillment routes this buyer can use.
  //
  // `methods` is what the storefront's picker reads. `route` is the old
  // single-route answer, kept for anything that still reads it: group when
  // Шуурхай is open, otherwise Robux Send if possible, otherwise gamepass.
  async getFulfillmentRoute(req, res) {
    try {
      const user = await this.getUser(req.session.userId);
      if (!user) {
        return res.status(404).json({ success: false, error: 'Хэрэглэгч олдсонгүй.' });
      }

      const { methods } = await this.describeMethods(req, user);
      const route = methods.group.visible && methods.group.eligible
        ? 'group'
        : methods.robuxSend.available
          ? 'robux_send'
          : fallbackRoute();

      res.json({
        success: true,
        route,
        methods,
        // Messenger is the help desk now, not a delivery route.
        supportUrl: messengerUrl(),
        messengerUrl: messengerUrl(),
        contactUrl: contactUrl(),
        gamepass: methods.gamepass
      });
    } catch (error) {
      console.error('Get fulfillment route error:', error);
      res.json({
        success: true,
        route: fallbackRoute(),
        methods: null,
        supportUrl: messengerUrl(),
        messengerUrl: messengerUrl(),
        contactUrl: contactUrl(),
        reason: 'eligibility_check_failed'
      });
    }
  }

}

module.exports = GroupController;

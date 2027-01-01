const { ensurePhoneLinked } = require('./phone-controller');
const { GAMEPASS_DISABLED_MESSAGE } = require('../services/gamepass-route');
const { isMethodEnabled, ROBUX_SEND_DISABLED_MESSAGE, MANUAL_DISABLED_MESSAGE } = require('../services/delivery-methods');
const { buyerId, isGuest } = require('../services/guest-buyer');
const { contactUrl, MESSENGER_NOT_CONFIGURED_MESSAGE } = require('../services/manual-route');
const { evaluateReadiness, requiredMinimumAge, parseAgeRating } = require('../services/experience-readiness');
const { freshAccessToken } = require('../services/roblox-token');
const { priceForPackage } = require('../services/pricing');
const { generateUniqueReference } = require('../services/payment-reference');
const { checkVip, VIP_INELIGIBLE_MESSAGE } = require('../services/group-vip');
const { checkRecipientVip, publicVip } = require('../services/recipient-vip');
const { vipCapacity, overCapacityMessage } = require('../services/group-balance');
const referrals = require('../services/referrals');
const { ORDER_STATUS, OPEN_FOR_BUYER } = require('../services/order-status');
const { botSeesPass, activeBot } = require('../services/gamepass-delivery');
const gameSetup = require('../services/game-setup');
const robuxSend = require('../services/robux-send');

// Roblox takes 30% of a Game Pass sale, so the seller keeps 0.70 of the list
// price. To put N Robux in the buyer's hands we must therefore list — and pay
// — N / 0.70, not N * 1.30: those are different numbers (1143 vs 1040 for an
// 800 Robux order), and the second one silently short-changes the buyer by ~9%
// because 1040 * 0.70 = 728, not 800.
const SELLER_PAYOUT_RATE = 0.70;

// The Game Pass is a delivery mechanism, not a product the buyer is choosing
// to publish — so we name it, not them. Asking a teenager buying Robux to
// invent a pass name and description was our plumbing leaking into their task,
// and every value they typed was thrown away anyway.
//
// The payment reference goes in the name because that is the one string an
// admin already has in front of them when reconciling a bank transfer: seeing
// the same code on the Roblox pass is what makes "is this the right pass?"
// answerable at a glance. Roblox caps pass names at 50 characters, and
// `RBX 1,700 Robux · RBX-K7M2QP` sits comfortably inside that.
// What the buyer's Game Pass is called on Roblox: the brand, and nothing else.
//
// It used to carry the amount and the payment reference, on the reasoning that
// a pass showing "rbxmn 100 RBX-APN9YS" ties itself back to a bank transfer
// without anyone opening the admin queue. That redundancy is gone by choice.
// Reconciliation does not depend on it — an order stores its own
// roblox_gamepass_id and payment_reference, and the queue links the two — and
// Roblox moderates this text per item and asynchronously, so what a buyer
// actually sees on a pass page was never guaranteed to be the string sent
// here. A fixed brand is one less moderated string per order.
//
// Consequence worth knowing: looking at a pass on Roblox alone no longer tells
// you which order it belongs to. Match it by id through the admin queue.
const GAME_PASS_IDENTITY = { name: 'rbxmn', description: 'rbxmn' };

// How long a pass made for a payment window stays good for the order that
// follows it, so closing the window and trying again does not litter the
// buyer's game with passes.
const PREPARED_PASS_MS = 30 * 60 * 1000;

const PASS_FAILED_MESSAGE = 'Roblox дээр Game Pass үүсгэж чадсангүй. Experience-ийн зөвшөөрөл болон үнийг шалгана уу.';

async function validTopup({packageId, robuxAmount, fruitId}) {
  if (fruitId !== undefined) return false;
  if (robuxAmount === undefined) return Number.isSafeInteger(Number(packageId)) && Number(packageId) > 0;
  const { quoteRobux } = await import('../../public/js/common/shop.mjs');
  return packageId === undefined && Boolean(quoteRobux(robuxAmount));
}

const ROBLOX_SILENT_MESSAGE = 'Roblox хариу өгсөнгүй тул тоглоомыг тань шалгаж чадсангүй. Түр хүлээгээд дахин оролдоно уу.';
const problemText = (problems) => problems.map((each) => `${each.title}. ${each.text}`).join(' ') || null;

class GamePassController {
  static validTopup = validTopup;

  constructor(dbHelpers, RobloxAuth) {
    this.dbHelpers = dbHelpers;
    this.RobloxAuth = RobloxAuth;
    // How patiently to ask whether the bot sees a new pass; tests do not wait.
    this.passCheck = undefined;
  }

  getSettingValue(key) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getSetting(key, (error, row) => {
        if (error) reject(error);
        else resolve(row?.value || '');
      });
    });
  }

  getActiveOrderForUser(userId) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getActiveOrderForUser(userId, (error, row) => (error ? reject(error) : resolve(row)));
    });
  }

  // The order to show instead of making another. A signed-in account has one at
  // a time. A guest may buy more than one thing for the same account, but only
  // once each unpaid order is dealt with, and never the same thing twice while
  // it is on its way.
  async orderInTheWay(req, userId, isSame) {
    if (!isGuest(req)) return this.getActiveOrderForUser(userId);
    const open = await new Promise((resolve, reject) => {
      this.dbHelpers.getOpenOrdersForUser(userId, (error, rows) => (error ? reject(error) : resolve(rows)));
    });
    return open.find((order) => OPEN_FOR_BUYER.includes(order.status)) || open.find(isSame) || null;
  }

  getPackage(id) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getPackageById(Number(id), (error, row) => (error ? reject(error) : resolve(row)));
    });
  }

  // Whether an order is for the Robux being asked for now, by amount or package.
  async sameTopup({ robuxAmount, packageId }) {
    const robux = Number(robuxAmount ?? (await this.getPackage(packageId))?.robux_amount);
    return (order) => order.delivery_method !== 'fruit' && Number(order.price) === robux;
  }

  // A guest agreed to an amount and a price. If either has changed since, they
  // are shown the new ones instead of being charged them. True when answered.
  static refusedAsChanged(req, res, quote) {
    const { amountMnt, robux } = req.body;
    if (!isGuest(req) || amountMnt === undefined) return false;
    if (Number(amountMnt) === quote.amountMnt && Number(robux) === quote.deliveredRobux) return false;
    res.status(409).json({ success: false, reason: 'price_changed', error: 'Үнэ эсвэл Robux-ийн хэмжээ өөрчлөгдсөн байна. Дахин шалгана уу.' });
    return true;
  }

  // The accounts customers can transfer to. Always read fresh, so an order
  // created a second after an admin edited them quotes the new list.
  //
  // Returns every active account rather than one: the buyer transfers into
  // whichever bank is also theirs. Nothing downstream depends on which they
  // pick — a payment is tied to its order by the RBX-XXXXXX reference, not by
  // the account it landed in.
  async getBankDetails() {
    const rows = await new Promise((resolve, reject) => {
      this.dbHelpers.listActiveBankAccounts((error, result) => (error ? reject(error) : resolve(result)));
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.bank_name,
      accountNumber: row.account_number,
      accountHolder: row.account_holder
    }));
  }

  // An exact quantity always uses the tier schedule, never a browser price.
  // Existing package ids continue to resolve against the admin catalogue.
  async quotePackage(userId, packageId, amount) {
    let pkg;
    if (amount !== undefined) {
      const { quoteRobux } = await import('../../public/js/common/shop.mjs');
      const rate = quoteRobux(amount);
      if (rate && packageId === undefined) {
        pkg = { robux_amount: amount, price_mnt: rate.priceMnt, discount_percent: rate.discountPercent, is_active: true };
      }
    } else {
      pkg = await this.getPackage(packageId);
    }
    if (!pkg || !pkg.is_active) {
      const error = new Error('Энэ багц дууссан байна. Үнээ шалгаад дахин үргэлжлүүлнэ үү.');
      error.code = 'PACKAGE_NOT_FOUND';
      throw error;
    }

    const desiredRobux = pkg.robux_amount;
    const event = await this.getActiveEventBonus();
    const bonusPercent = event?.bonusPercent || 0;
    // userId is null for a guest, who has no history and no code of their own.
    // Resolved server-side from the buyer's stored attribution — the client
    // never sends a referral code at checkout, so the bonus can't be forged by
    // anyone who simply knows a creator's code.
    const terms = await referrals.resolveTermsForUser(this.dbHelpers, userId);
    const priced = await priceForPackage(
      this.dbHelpers, userId, pkg, bonusPercent, terms.bonusPercent, terms.maxBonusRobux
    );

    return {
      pkg,
      desiredRobux,
      event,
      bonusPercent,
      terms,
      ...priced,
      ratePer100Mnt: Math.round((priced.amountMnt / desiredRobux) * 100)
    };
  }

  // The fields both order routes return. Each adds its own on top — the Game
  // Pass id and purchase URL for one, the group link for the other.
  static quoteResponse(quote, { orderId, paymentReference, banks }) {
    const { terms } = quote;
    return {
      success: true,
      orderId,
      requestedRobux: quote.desiredRobux,
      deliveredRobux: quote.deliveredRobux,
      bonusPercent: quote.bonusPercent,
      eventName: quote.event?.name || null,
      referralCode: terms.active ? terms.code : null,
      referralBonusPercent: terms.active ? terms.bonusPercent : 0,
      referralBonusRobux: quote.referralBonusRobux,
      packageDiscountPercent: quote.packageDiscountPercent,
      levelDiscountPercent: quote.levelDiscountPercent,
      amountMnt: quote.amountMnt,
      ratePer100Mnt: quote.ratePer100Mnt,
      paymentReference,
      banks,
      status: 'awaiting_payment'
    };
  }

  // Resends the same order already in flight instead of creating a second
  // one — the frontend just shows the same payment panel again.
  async respondWithExistingOrder(res, order) {
    res.json({
      success: true,
      message: 'Танд аль хэдийн хүлээгдэж буй захиалга байна.',
      orderId: order.id,
      gamePassId: order.roblox_gamepass_id,
      purchaseUrl: order.roblox_gamepass_id ? `https://www.roblox.com/game-pass/${order.roblox_gamepass_id}` : null,
      requestedRobux: order.price,
      deliveredRobux: order.delivered_robux || order.price,
      bonusPercent: Number(order.bonus_percent) || 0,
      listedPrice: order.listed_price,
      amountMnt: order.amount_mnt,
      ratePer100Mnt: order.rate_per_100_mnt,
      paymentReference: order.payment_reference,
      deliveryMethod: order.delivery_method,
      productName: order.delivery_method === 'fruit' ? order.name : undefined,
      banks: await this.getBankDetails(),
      status: order.status
    });
  }

  // Stamps the referral terms onto the order and opens a pending earning.
  //
  // Both writes are best-effort by design: the customer has already been
  // quoted a price and had a real Game Pass created for them, so a failure in
  // referral bookkeeping must never turn into a failed order. A lost earning
  // is a support ticket; a lost order is someone's money.
  async attachReferralToOrder(orderId, terms, orderRobux, bonusRobux) {
    if (!terms.active) return;

    try {
      await new Promise((resolve, reject) => {
        this.dbHelpers.transitionOrderStatus(
          orderId,
          [ORDER_STATUS.AWAITING_PAYMENT],
          ORDER_STATUS.AWAITING_PAYMENT,
          { referral_code_id: terms.referralCodeId, referral_bonus_percent: terms.bonusPercent },
          (error, result) => (error ? reject(error) : resolve(result))
        );
      });

      await referrals.recordPendingEarning(this.dbHelpers, {
        terms: { ...terms, refereeUserId: terms.refereeUserId },
        orderId,
        orderRobux,
        bonusRobux
      });
    } catch (error) {
      console.error(`Failed to attach referral to order #${orderId}:`, error.message);
    }
  }

  // The bonus % is always looked up here, server-side, at the moment of
  // purchase — never taken from the client — so it can't be forged.
  getActiveEventBonus() {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getActiveEvent((error, event) => {
        if (error) reject(error);
        else resolve(event ? { name: event.name, bonusPercent: Number(event.bonus_percent), endsAt: event.ends_at } : null);
      });
    });
  }

  // One of the buyer's games as it stands on Roblox, and in `problems` what it
  // still lacks. Throws when Roblox gives no usable answer.
  async checkExperience(universeId, accessToken, userId) {
    const bot = await activeBot(this.dbHelpers);
    const [universe, access] = await Promise.all([
      this.RobloxAuth.getUniverse(universeId, accessToken),
      gameSetup.botAccess(bot, universeId)
    ]);

    // The Open Cloud resource has been seen without a readable ageRating for
    // a game that is rated. Fall back to the rating roblox.com shows on the
    // game page. If that lookup fails too, the experience reads as unrated —
    // failing closed, as the rest of the readiness check does.
    let fallbackMinimumAge = null;
    if (parseAgeRating(universe?.ageRating) === null
        && typeof this.RobloxAuth.getAgeRecommendation === 'function') {
      console.warn(`Universe ${universeId}: Open Cloud ageRating unreadable (${JSON.stringify(universe?.ageRating ?? null)}); using game-page rating.`);
      try {
        fallbackMinimumAge = await this.RobloxAuth.getAgeRecommendation(universeId);
      } catch (error) {
        console.error(`Age recommendation lookup for ${universeId} failed:`, error.response?.status || error.message);
      }
    }
    const readiness = evaluateReadiness(universe, { fallbackMinimumAge, botCanOpen: access.canOpen });
    const closed = readiness.missing.includes('access');
    if (closed && access.canOpen === null) throw new Error(`cannot tell whether the bot may enter (${access.status})`);
    const friend = closed ? await this.checkFriend(bot, userId) : null;
    const problems = gameSetup.gameProblems({ readiness, access, friend, bot });
    return { ...readiness, friend, problems, ready: problems.length === 0 };
  }

  // Takes up a friend request that is waiting, so checking is also accepting.
  async checkFriend(bot, userId) {
    const user = await new Promise((resolve, reject) => {
      this.dbHelpers.getUserById(userId, (error, row) => (error ? reject(error) : resolve(row)));
    });
    return gameSetup.friendship(bot, user?.roblox_id);
  }

  // What the storefront's setup checklist needs, and nothing more.
  static publicReadiness(universeId, readiness) {
    return {
      universeId: String(universeId),
      displayName: readiness.displayName,
      isPublic: readiness.isPublic,
      rated: readiness.rated,
      minimumAge: readiness.minimumAge,
      requiredAge: readiness.requiredAge,
      ageOk: readiness.ageOk,
      missing: readiness.missing,
      ready: readiness.ready,
      problems: readiness.problems,
      message: problemText(readiness.problems)
    };
  }

  // GET /gamepass/readiness — one row per experience the buyer granted us,
  // so the checklist can tick itself off as they finish each step on Roblox.
  // Only universes from this session's own grant are ever looked up.
  async getExperienceReadiness(req, res) {
    if (!await isMethodEnabled(this.dbHelpers, 'gamepass')) {
      return res.status(403).json({ success: false, error: GAMEPASS_DISABLED_MESSAGE, reason: 'gamepass_route_disabled' });
    }

    const authorized = (req.session.authorizedUniverseIds || []).map(String);
    const requested = req.query.universeId ? String(req.query.universeId) : null;
    if (requested && !authorized.includes(requested)) {
      return res.status(403).json({ success: false, error: 'Энэ тоглоомд зөвшөөрөл өгөөгүй байна.' });
    }
    const universeIds = requested ? [requested] : authorized.slice(0, 10);
    // Renewed through the OAuth refresh token if the 15-minute one lapsed.
    const token = await freshAccessToken(req, this.RobloxAuth);

    const experiences = await Promise.all(universeIds.map(async (universeId) => {
      try {
        const readiness = await this.checkExperience(universeId, token, req.session.userId);
        return GamePassController.publicReadiness(universeId, readiness);
      } catch (error) {
        console.error(`Readiness check for universe ${universeId} failed:`, error.response?.status || error.message);
        const found = gameSetup.lookupProblem(error);
        if (found) return { universeId, ready: false, problems: [found], message: problemText([found]) };
        return { universeId, ready: false, error: ROBLOX_SILENT_MESSAGE };
      }
    }));

    res.json({ success: true, requiredAge: requiredMinimumAge(), experiences });
  }

  // POST /gamepass/check — «Шалгаад үргэлжлүүлэх» in the step-by-step guide.
  // Answers whether they can go on to pay and, if not, everything that is still
  // missing. With several games shared and none named, the first ready one wins.
  async checkSetup(req, res) {
    if (!await isMethodEnabled(this.dbHelpers, 'gamepass')) {
      return res.status(403).json({ success: false, error: GAMEPASS_DISABLED_MESSAGE, reason: 'gamepass_route_disabled' });
    }
    const authorized = (req.session.authorizedUniverseIds || []).map(String);
    const requested = String(req.body?.universeId || '');
    if (requested && !authorized.includes(requested)) {
      return res.status(403).json({ success: false, error: 'Энэ тоглоомд зөвшөөрөл өгөөгүй байна.' });
    }

    try {
      const bot = await activeBot(this.dbHelpers);
      const answer = (problems, { universeId = null, friend = null } = {}) => res.json({
        success: true, ready: problems.length === 0, universeId, problems, friend, bot: gameSetup.botInfo(bot)
      });

      const token = authorized.length ? await freshAccessToken(req, this.RobloxAuth) : null;
      if (!token) {
        // No game to look at yet, but being friends can already be answered. A
        // new game needs it, and it has to come before inviting the bot.
        const friend = bot?.cookie ? await this.checkFriend(bot, req.session.userId) : null;
        const ids = [friend === 'no' && 'friend', friend === 'failed' && 'friend_failed', authorized.length ? 'expired' : 'select'];
        return answer(ids.filter(Boolean).map((id) => gameSetup.problem(id, { bot: bot?.username || 'Bot' })), { friend });
      }

      const games = await Promise.all((requested ? [requested] : authorized.slice(0, 10)).map(async (universeId) => {
        try {
          const readiness = await this.checkExperience(universeId, token, req.session.userId);
          return { universeId, friend: readiness.friend, problems: readiness.problems };
        } catch (error) {
          console.error(`Setup check for universe ${universeId} failed:`, error.response?.status || error.message);
          const found = gameSetup.lookupProblem(error);
          return found && { universeId, problems: [found] };
        }
      }));
      // The one that is ready, or else the one closest to it.
      const [best] = games.filter(Boolean).sort((a, b) => a.problems.length - b.problems.length);
      if (!best) throw new Error('no answer for any game');
      return answer(best.problems, best);
    } catch (error) {
      console.error('Game setup check failed:', error.message);
      res.status(502).json({
        success: false, error: ROBLOX_SILENT_MESSAGE, reason: 'readiness_check_failed'
      });
    }
  }

  // POST /gamepass/make-public — EXPERIMENT. Tries to switch the buyer's
  // experience to Public for them, then re-reads it from Roblox: the answer
  // to "did it work" is the universe's visibility afterwards, not the PATCH
  // status. Any failure leaves the manual step in place, so nothing is lost
  // when Roblox refuses.
  async makeExperiencePublic(req, res) {
    if (!await isMethodEnabled(this.dbHelpers, 'gamepass')) {
      return res.status(403).json({ success: false, error: GAMEPASS_DISABLED_MESSAGE, reason: 'gamepass_route_disabled' });
    }

    const universeId = String(req.body?.universeId || '');
    const authorized = (req.session.authorizedUniverseIds || []).map(String);
    if (!/^\d+$/.test(universeId) || !authorized.includes(universeId)) {
      return res.status(403).json({ success: false, error: 'Энэ тоглоомд зөвшөөрөл өгөөгүй байна.' });
    }
    const token = await freshAccessToken(req, this.RobloxAuth);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Roblox зөвшөөрлийн хугацаа дууссан. Дахин нэвтэрнэ үү.' });
    }

    let before;
    try {
      before = await this.checkExperience(universeId, token, req.session.userId);
    } catch (error) {
      console.error('make-public: readiness read failed:', error.response?.status || error.message);
      return res.status(502).json({ success: false, error: 'Тоглоомын тохиргоог Roblox-оос шалгаж чадсангүй. Дахин оролдоно уу.' });
    }

    if (before.isPublic) {
      return res.json({ success: true, readiness: GamePassController.publicReadiness(universeId, before) });
    }

    try {
      await this.RobloxAuth.setUniversePublic(universeId, token);
    } catch (error) {
      // The experiment's result lives in this log line. 403 usually means the
      // session predates the universe:write scope; 400 means the field is not
      // writable through Open Cloud.
      console.error(
        `make-public: Roblox refused PATCH visibility on universe ${universeId}:`,
        error.response?.status,
        JSON.stringify(error.response?.data || error.message)
      );
      const status = error.response?.status;
      return res.status(status === 401 || status === 403 ? 403 : 502).json({
        success: false,
        error: status === 401 || status === 403
          ? 'Автоматаар Public болгох зөвшөөрөл алга. Дахин нэвтэрч зөвшөөрөх эсвэл Settings хэсгээс өөрөө Public болгоно уу.'
          : 'Автоматаар Public болгож чадсангүй. Creator Dashboard / Settings хэсгээс өөрөө Public болгоно уу.',
        reason: 'make_public_refused'
      });
    }

    let after;
    try {
      after = await this.checkExperience(universeId, token, req.session.userId);
    } catch {
      after = before;
    }
    console.log(`make-public: universe ${universeId} PATCH accepted; visibility now public=${after.isPublic}`);

    if (!after.isPublic) {
      return res.status(502).json({
        success: false,
        error: 'Roblox хүсэлтийг хүлээж авсан ч тоглоом Public болсонгүй. Settings хэсгээс өөрөө Public болгоно уу.',
        reason: 'make_public_no_effect',
        readiness: GamePassController.publicReadiness(universeId, after)
      });
    }
    res.json({ success: true, readiness: GamePassController.publicReadiness(universeId, after) });
  }

  // The pass for this order, made on the buyer's game and seen by the bot. One
  // made a moment ago at the same price on the same game is used again.
  async preparePass(req, { universeId, price, accessToken }) {
    let pass = req.session.preparedPass;
    if (!pass || pass.universeId !== universeId || pass.price !== price || Date.now() - pass.at > PREPARED_PASS_MS) {
      const created = await this.RobloxAuth.createGamePass({
        accessToken, universeId, ...GAME_PASS_IDENTITY, price
      });
      pass = { gamePassId: String(created.gamePassId), universeId, price, at: Date.now(), seen: false };
      req.session.preparedPass = pass;
    }
    if (!pass.seen) {
      pass.seen = (await botSeesPass(this.dbHelpers, this.RobloxAuth, pass, this.passCheck)).seen;
    }
    return pass;
  }

  // Everything that has to be true before a buyer is asked to pay: a game of
  // theirs that is ready, a pass on it, and the bot able to see that pass.
  // Answers the request itself and returns null when something is missing;
  // `reason` tells the page what to show next.
  async readyPass(req, res) {
    const refuse = (status, body) => {
      res.status(status).json(body);
      return null;
    };
    const { packageId, universeId } = req.body;
    const authorizedUniverseIds = (req.session.authorizedUniverseIds || []).map(String);

    // Refused here as well as hidden in the storefront: the client decides what
    // to render, the server decides what may exist. Taking money for a delivery
    // Roblox no longer permits is the failure this prevents.
    if (!await isMethodEnabled(this.dbHelpers, 'gamepass')) {
      return refuse(403, {
        success: false,
        error: GAMEPASS_DISABLED_MESSAGE,
        reason: 'gamepass_route_disabled'
      });
    }

    if (!req.session.userId) {
      return refuse(401, { success: false, error: 'Эхлээд Roblox аккаунтаа холбоно уу.' });
    }

    if (!await validTopup(req.body)) {
      return refuse(400, { success: false, error: '100-аас доошгүй бүхэл тоогоор Robux хэмжээг оруулна уу.' });
    }

    // Renewed silently through the OAuth refresh token; only a buyer whose
    // Roblox consent is truly gone is asked to sign in again.
    const accessToken = await freshAccessToken(req, this.RobloxAuth);
    if (!accessToken) {
      return refuse(401, {
        success: false,
        error: 'Roblox зөвшөөрлийн хугацаа дууссан. Дахин нэвтэрнэ үү.'
      });
    }

    // The buyer only has to choose an experience when they authorized more
    // than one. With exactly one there is nothing to decide, so deciding it
    // for them removes a step; with none, no amount of UI helps — say so
    // plainly and point at the route that does work.
    if (!authorizedUniverseIds.length) {
      return refuse(403, {
        success: false,
        error:
          'Танд Game Pass үүсгэх боломжтой Roblox experience алга байна. '
          + 'Хэдэн өдрийн дараа өөр аргаар автоматаар хүргэх боломжтой болно.',
        reason: 'no_authorized_universe',
        problems: [gameSetup.problem('select')]
      });
    }

    // Auto-selection only fills a gap; it never overrides. A client that
    // names a universe is always held to it, so asking for one we were not
    // granted stays a 403 rather than quietly succeeding against a different
    // experience than the caller asked for.
    const requestedUniverseId = String(universeId || '');
    const normalizedUniverseId = requestedUniverseId
      || (authorizedUniverseIds.length === 1 ? authorizedUniverseIds[0] : '');

    if (!/^\d+$/.test(normalizedUniverseId)) {
      return refuse(400, {
        success: false,
        error: 'Аль experience дээр үүсгэхээ сонгоно уу.',
        reason: 'universe_required'
      });
    }

    if (!authorizedUniverseIds.includes(normalizedUniverseId)) {
      return refuse(403, {
        success: false,
        error: 'Энэ experience-д Game Pass үүсгэх зөвшөөрөл өгөөгүй байна.'
      });
    }

    try {
      await ensurePhoneLinked(this.dbHelpers, req.session.userId);

      const existing = await this.getActiveOrderForUser(req.session.userId);
      if (existing) {
        await this.respondWithExistingOrder(res, existing);
        return null;
      }

      // Checked live, right before the pass exists: the buyer may have
      // flipped the experience back to private since the storefront last
      // asked. Fails closed — see services/experience-readiness.js.
      let readiness;
      try {
        readiness = await this.checkExperience(normalizedUniverseId, accessToken, req.session.userId);
      } catch (error) {
        console.error('Experience readiness check failed:', error.response?.status || error.message);
        const found = gameSetup.lookupProblem(error);
        if (found) {
          return refuse(409, {
            success: false, error: problemText([found]), problems: [found], reason: 'experience_not_ready'
          });
        }
        return refuse(502, {
          success: false,
          error: ROBLOX_SILENT_MESSAGE,
          reason: 'readiness_check_failed'
        });
      }
      if (!readiness.ready) {
        return refuse(409, {
          success: false,
          error: problemText(readiness.problems),
          problems: readiness.problems,
          reason: 'experience_not_ready',
          readiness: GamePassController.publicReadiness(normalizedUniverseId, readiness)
        });
      }

      const quote = await this.quotePackage(req.session.userId, packageId, req.body.robuxAmount);
      const listedPrice = Math.ceil(quote.deliveredRobux / SELLER_PAYOUT_RATE);

      let pass;
      try {
        pass = await this.preparePass(req, { universeId: normalizedUniverseId, price: listedPrice, accessToken });
      } catch (error) {
        console.error('Create Roblox game pass error:', error.response?.data || error.message);
        return refuse(error.response?.status >= 400 && error.response?.status < 500 ? 400 : 502, {
          success: false, error: PASS_FAILED_MESSAGE, reason: 'pass_failed'
        });
      }
      if (!pass.seen) {
        return refuse(409, {
          success: false,
          error: 'Манай bot таны Game Pass-ийг одоогоор харахгүй байна.',
          reason: 'bot_cannot_see'
        });
      }
      return { quote, pass, listedPrice };
    } catch (error) {
      if (error.code === 'PHONE_NOT_LINKED') return refuse(403, { success: false, error: error.message });
      if (error.code === 'PACKAGE_NOT_FOUND') return refuse(400, { success: false, error: error.message });
      console.error('Preparing a game pass order failed:', error.response?.data || error.message);
      return refuse(502, { success: false, error: PASS_FAILED_MESSAGE, reason: 'pass_failed' });
    }
  }

  // POST /gamepass/prepare — the same checks with no order at the end, so the
  // payment window only opens for a pass the bot can really buy.
  async prepareGamePass(req, res) {
    if (await this.readyPass(req, res)) res.json({ success: true });
  }

  async createGamePass(req, res) {
    const ready = await this.readyPass(req, res);
    if (!ready) return;
    const { quote, pass, listedPrice } = ready;
    const { desiredRobux, deliveredRobux, terms, referralBonusRobux } = quote;

    try {
      const paymentReference = await generateUniqueReference(this.dbHelpers);
      const gamePass = await new Promise((resolve, reject) => {
        this.dbHelpers.createGamePassOrder(
          req.session.userId,
          GAME_PASS_IDENTITY.name,
          GAME_PASS_IDENTITY.description,
          desiredRobux,
          pass.gamePassId,
          pass.universeId,
          listedPrice,
          quote.amountMnt,
          quote.ratePer100Mnt,
          paymentReference,
          deliveredRobux,
          quote.bonusPercent,
          (error, result) => error ? reject(error) : resolve(result)
        );
      });
      // One pass, one order.
      delete req.session.preparedPass;

      // Written as `pending`: the creator has earned nothing yet, and will
      // not until this order is actually delivered.
      await this.attachReferralToOrder(gamePass.id, terms, desiredRobux, referralBonusRobux);

      res.json({
        ...GamePassController.quoteResponse(quote, {
          orderId: gamePass.id,
          paymentReference,
          banks: await this.getBankDetails()
        }),
        message: 'Game Pass үүслээ. Төлбөр баталгаажуулах дараалалд нэмэгдлээ.',
        deliveryMethod: 'gamepass',
        gamePassId: pass.gamePassId,
        purchaseUrl: `https://www.roblox.com/game-pass/${pass.gamePassId}`,
        listedPrice
      });
    } catch (error) {
      console.error('Create game pass order error:', error.message);
      res.status(500).json({ success: false, error: 'Захиалга үүсгэж чадсангүй. Дахин оролдоно уу.' });
    }
  }

  async createGroupOrder(req, res) {
    const userId = buyerId(req);
    const guest = isGuest(req);
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Эхлээд Roblox аккаунтаа холбоно уу.' });
    }

    const { packageId } = req.body;
    if (!await validTopup(req.body)) {
      return res.status(400).json({ success: false, error: '100-аас доошгүй бүхэл тоогоор Robux хэмжээг оруулна уу.' });
    }

    try {
      if (!guest) await ensurePhoneLinked(this.dbHelpers, userId);

      const existing = await this.orderInTheWay(req, userId, await this.sameTopup(req.body));
      if (existing) {
        return this.respondWithExistingOrder(res, existing);
      }

      const groupId = await this.getSettingValue('group_id');
      if (!groupId) {
        return res.status(503).json({
          success: false,
          error: 'Үйлчилгээ түр хугацаанд боломжгүй байна. Дэмжлэгтэй холбогдоно уу.'
        });
      }

      // The route is the server's decision, not the client's. Without this
      // check a buyer could call this endpoint directly, skip the Gamepass
      // route entirely, and end up with a paid order that Roblox will refuse
      // to fulfil until their membership matures.
      const user = guest ? null : await new Promise((resolve, reject) => {
        this.dbHelpers.getUserById(userId, (error, row) => (error ? reject(error) : resolve(row)));
      });
      const eligibility = guest ? null : await checkVip(this.dbHelpers, user, groupId);
      if (!guest && !eligibility.eligible) {
        return res.status(403).json({
          success: false,
          // Neither branch names the delivery route. What the buyer can act on
          // is the wait, so the wait is all they are told.
          error: eligibility.status === 'ineligible'
            ? VIP_INELIGIBLE_MESSAGE
            : eligibility.status === 'unknown'
            ? 'VIP эрхийг Roblox дээр шалгаж чадсангүй. Түр хүлээгээд дахин оролдоно уу.'
            : eligibility.isMember
            ? `Таны аккаунт бэлэн болоход ${eligibility.daysRemaining} хоног үлдлээ.`
            : `Таны аккаунт хараахан бэлэн болоогүй байна. ${eligibility.requiredDays} хоногийн дараа захиалга үүсгэх боломжтой болно.`,
          reason: eligibility.reason,
          // Only the countdown crosses the wire. joinedAt, the membership
          // source and the group id stay on this side of it.
          eligibility: {
            requiredDays: eligibility.requiredDays,
            daysRemaining: eligibility.daysRemaining
          },
          // Tells the frontend what to offer instead.
          alternativeRoute: 'gamepass'
        });
      }

      const quote = await this.quotePackage(guest ? null : userId, packageId, req.body.robuxAmount);
      const { desiredRobux, deliveredRobux, terms, referralBonusRobux } = quote;
      if (GamePassController.refusedAsChanged(req, res, quote)) return;

      if (guest) {
        const vip = await checkRecipientVip(this.dbHelpers, req.guest.robloxId, { robux: deliveredRobux });
        if (vip.status !== 'ready') {
          return res.status(409).json({
            success: false, reason: 'guest_vip_changed', vip: publicVip(vip),
            error: 'Шууд цэнэглэх боломжтой эсэхийг одоогоор баталгаажуулж чадсангүй.'
          });
        }
      }

      const tooMuch = guest ? null : overCapacityMessage(deliveredRobux, await vipCapacity(this.dbHelpers, groupId));
      if (tooMuch) {
        return res.status(409).json({ success: false, error: tooMuch, reason: 'group_balance_low' });
      }

      const paymentReference = await generateUniqueReference(this.dbHelpers);

      const order = await new Promise((resolve, reject) => {
        this.dbHelpers.createGroupOrder(
          userId,
          desiredRobux,
          quote.amountMnt,
          quote.ratePer100Mnt,
          paymentReference,
          deliveredRobux,
          quote.bonusPercent,
          (error, result) => (error ? reject(error) : resolve(result))
        );
      });

      await this.attachReferralToOrder(order.id, terms, desiredRobux, referralBonusRobux);

      res.json({
        ...GamePassController.quoteResponse(quote, {
          orderId: order.id,
          paymentReference,
          banks: await this.getBankDetails()
        }),
        message: 'Захиалга үүслээ. Төлбөр баталгаажуулах дараалалд нэмэгдлээ.',
        deliveryMethod: 'group',
        groupId,
        groupUrl: `https://www.roblox.com/groups/${groupId}`
      });
    } catch (error) {
      if (error.code === 'PHONE_NOT_LINKED') {
        return res.status(403).json({ success: false, error: error.message });
      }
      if (error.code === 'PACKAGE_NOT_FOUND') {
        return res.status(400).json({ success: false, error: error.message });
      }
      console.error('Create group order error:', error.response?.data || error.message);
      res.status(500).json({ success: false, error: 'Захиалга үүсгэж чадсангүй. Дахин оролдоно уу.' });
    }
  }

  // The Robux figure on the poster determines the price only. The
  // operator delivers one named permanent fruit, never a currency payout.
  async createFruitOrder(req, res) {
    const { fruitId, packageId, robuxAmount } = req.body;
    const { fruitById, quoteRobux } = await import('../../public/js/common/shop.mjs');
    const product = fruitById(fruitId);
    if (!product || packageId !== undefined || robuxAmount !== undefined)
      return res.status(400).json({success:false, error:'Жимсээ дахин сонгоно уу.'});
    const userId = buyerId(req);
    try {
      if (!isGuest(req)) await ensurePhoneLinked(this.dbHelpers, userId);
      const existing = await this.orderInTheWay(req, userId, (order) => order.description === 'Blox Fruits · ' + product.id);
      if (existing) return this.respondWithExistingOrder(res, existing);
      const paymentReference = await generateUniqueReference(this.dbHelpers);
      const amountMnt = quoteRobux(product.amount).total;
      const orderId = await new Promise((resolve,reject) => {
        this.dbHelpers.createFruitOrder(userId, product, amountMnt, paymentReference,
          (err,id) => err ? reject(err) : resolve(id));
      });
      res.json({success:true, orderId, amountMnt, paymentReference, deliveryMethod:'fruit',
        productName:product.title, status:'awaiting_payment', deliveredRobux:0, requestedRobux:0});
    } catch (error) {
      if (error.code === 'PHONE_NOT_LINKED') return res.status(403).json({success:false,error:error.message});
      console.error('Fruit order failed', error.code);
      res.status(500).json({success:false,error:'Захиалга үүсгэж чадсангүй. Дахин оролдоно уу.'});
    }
  }

  // The way out for a buyer who cannot get their game or Game Pass ready: they
  // pay now, send us the order code, and an admin does the setup with them. See
  // services/manual-route.js. Priced and referenced like every other order.
  async createManualOrder(req, res) {
    const userId = buyerId(req);
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Эхлээд Roblox аккаунтаа холбоно уу.' });
    }

    const { packageId } = req.body;
    if (!await validTopup(req.body)) {
      return res.status(400).json({ success: false, error: '100-аас доошгүй бүхэл тоогоор Robux хэмжээг оруулна уу.' });
    }

    // Signed in, an admin is the help offered with a Game Pass, so it closes
    // with that. By username it has a switch of its own.
    if (!await isMethodEnabled(this.dbHelpers, isGuest(req) ? 'guestManual' : 'gamepass')) {
      return res.status(403).json({ success: false, error: MANUAL_DISABLED_MESSAGE, reason: 'manual_disabled' });
    }

    // Refused before anything is written: a buyer with nowhere to send their
    // code would be a paid order nobody ever sees.
    if (!contactUrl()) {
      console.error('Manual order refused: no FACEBOOK_PAGE_URL or MESSENGER_URL.');
      return res.status(503).json({ success: false, error: MESSENGER_NOT_CONFIGURED_MESSAGE });
    }

    try {
      if (!isGuest(req)) await ensurePhoneLinked(this.dbHelpers, userId);

      const existing = await this.orderInTheWay(req, userId, await this.sameTopup(req.body));
      if (existing) {
        return this.respondWithExistingOrder(res, existing);
      }

      // A typed name earns nobody a discount, so a guest is quoted as no one.
      const quote = await this.quotePackage(isGuest(req) ? null : userId, packageId, req.body.robuxAmount);
      const { desiredRobux, deliveredRobux, terms, referralBonusRobux } = quote;
      if (GamePassController.refusedAsChanged(req, res, quote)) return;
      const paymentReference = await generateUniqueReference(this.dbHelpers);

      const order = await new Promise((resolve, reject) => {
        this.dbHelpers.createManualOrder(
          userId,
          desiredRobux,
          quote.amountMnt,
          quote.ratePer100Mnt,
          paymentReference,
          deliveredRobux,
          quote.bonusPercent,
          (error, result) => (error ? reject(error) : resolve(result))
        );
      });

      await this.attachReferralToOrder(order.id, terms, desiredRobux, referralBonusRobux);

      res.json({
        ...GamePassController.quoteResponse(quote, {
          orderId: order.id,
          paymentReference,
          banks: await this.getBankDetails()
        }),
        message: 'Захиалга үүслээ. Төлсний дараа кодоо манай Facebook хуудсанд (Cyraph Studios) эсвэл support@rbx.mn хаягаар илгээнэ үү.',
        deliveryMethod: 'manual'
      });
    } catch (error) {
      if (error.code === 'PHONE_NOT_LINKED') {
        return res.status(403).json({ success: false, error: error.message });
      }
      if (error.code === 'PACKAGE_NOT_FOUND') {
        return res.status(400).json({ success: false, error: error.message });
      }
      console.error('Create manual order error:', error.response?.data || error.message);
      res.status(500).json({ success: false, error: 'Захиалга үүсгэж чадсангүй. Дахин оролдоно уу.' });
    }
  }

  // Robux Send — see services/robux-send.js. Priced exactly like the other
  // routes. Two extra gates, both checked live before anything is written:
  // the amount must fit every cap (per order, buyer monthly, bot budget), and
  // the buyer must already be friends with the bot, because Roblox only lets
  // the bot send to a friend and a paid order nobody can deliver is the worst
  // outcome this flow can produce.
  async createRobuxSendOrder(req, res) {
    const { packageId } = req.body;
    if (!await isMethodEnabled(this.dbHelpers, 'robuxSend')) {
      return res.status(403).json({
        success: false,
        error: ROBUX_SEND_DISABLED_MESSAGE,
        reason: 'robux_send_disabled'
      });
    }
    if (!await validTopup(req.body)) {
      return res.status(400).json({ success: false, error: '100-аас доошгүй бүхэл тоогоор Robux хэмжээг оруулна уу.' });
    }

    try {
      await ensurePhoneLinked(this.dbHelpers, req.session.userId);

      const existing = await this.getActiveOrderForUser(req.session.userId);
      if (existing) {
        return this.respondWithExistingOrder(res, existing);
      }

      const quote = await this.quotePackage(req.session.userId, packageId, req.body.robuxAmount);
      const { desiredRobux, deliveredRobux, terms, referralBonusRobux } = quote;

      // Bonuses can push the delivered amount over the cap, so the check is
      // on what the bot would actually send.
      const usage = await robuxSend.getUsage(this.dbHelpers, req.session.userId);
      const refusal = robuxSend.refusalFor(deliveredRobux, usage);
      if (refusal) {
        return res.status(409).json({
          success: false,
          error: refusal,
          reason: 'robux_send_limit',
          available: usage.available
        });
      }

      const [bot, user] = await Promise.all([
        new Promise((resolve, reject) => {
          this.dbHelpers.getActiveSellerBot((error, row) => (error ? reject(error) : resolve(row)));
        }),
        new Promise((resolve, reject) => {
          this.dbHelpers.getUserById(req.session.userId, (error, row) => (error ? reject(error) : resolve(row)));
        })
      ]);
      if (!bot?.cookie) {
        return res.status(503).json({
          success: false,
          error: 'Robux Send түр боломжгүй байна. Өөр аргаар захиална уу.'
        });
      }

      let friendship;
      try {
        friendship = await robuxSend.ensureFriendship(bot, user?.roblox_id);
      } catch (error) {
        console.error('Robux Send friend check failed:', error.response?.status || error.message);
        return res.status(502).json({
          success: false,
          error: 'Roblox-оос найзын төлөв шалгаж чадсангүй. Дахин оролдоно уу.'
        });
      }
      if (friendship !== 'friends') {
        return res.status(409).json({
          success: false,
          error: 'Эхлээд манай bot аккаунтыг Roblox дээр найзаар нэмнэ үү, дараа нь «Шалгах» дарна уу.',
          reason: 'not_friends',
          botProfileUrl: robuxSend.botProfileUrl(bot)
        });
      }

      const paymentReference = await generateUniqueReference(this.dbHelpers);
      const order = await new Promise((resolve, reject) => {
        this.dbHelpers.createRobuxSendOrder(
          req.session.userId,
          desiredRobux,
          quote.amountMnt,
          quote.ratePer100Mnt,
          paymentReference,
          deliveredRobux,
          quote.bonusPercent,
          (error, result) => (error ? reject(error) : resolve(result))
        );
      });

      await this.attachReferralToOrder(order.id, terms, desiredRobux, referralBonusRobux);

      res.json({
        ...GamePassController.quoteResponse(quote, {
          orderId: order.id,
          paymentReference,
          banks: await this.getBankDetails()
        }),
        message: 'Захиалга үүслээ. Төлбөр баталгаажмагц Robux илгээгдэнэ.',
        deliveryMethod: 'robux_send'
      });
    } catch (error) {
      if (error.code === 'PHONE_NOT_LINKED') {
        return res.status(403).json({ success: false, error: error.message });
      }
      if (error.code === 'PACKAGE_NOT_FOUND') {
        return res.status(400).json({ success: false, error: error.message });
      }
      console.error('Create Robux Send order error:', error.response?.data || error.message);
      res.status(500).json({ success: false, error: 'Захиалга үүсгэж чадсангүй. Дахин оролдоно уу.' });
    }
  }

  // GET /robux-send/status — the buyer's Robux Send standing, and the live
  // friend check behind the «Шалгах» button (which also accepts a pending
  // friend request to the bot).
  async getRobuxSendStatus(req, res) {
    try {
      const [enabled, usage, bot, user] = await Promise.all([
        isMethodEnabled(this.dbHelpers, 'robuxSend'),
        robuxSend.getUsage(this.dbHelpers, req.session.userId),
        new Promise((resolve, reject) => {
          this.dbHelpers.getActiveSellerBot((error, row) => (error ? reject(error) : resolve(row)));
        }),
        new Promise((resolve, reject) => {
          this.dbHelpers.getUserById(req.session.userId, (error, row) => (error ? reject(error) : resolve(row)));
        })
      ]);

      let isFriend = null;
      if (enabled && bot?.cookie && req.query.checkFriend === '1') {
        try {
          isFriend = (await robuxSend.ensureFriendship(bot, user?.roblox_id)) === 'friends';
        } catch (error) {
          console.error('Robux Send friend check failed:', error.response?.status || error.message);
        }
      }

      res.json({
        success: true,
        available: enabled && Boolean(bot?.cookie) && usage.available >= 10,
        disabled: !enabled,
        maxPerOrder: usage.limits.maxPerOrder,
        buyerRemaining: usage.buyerRemaining,
        orderLimit: usage.available,
        botProfileUrl: robuxSend.botProfileUrl(bot),
        botUsername: bot?.username || null,
        isFriend
      });
    } catch (error) {
      console.error('Robux Send status error:', error);
      res.status(500).json({ success: false, error: 'Robux Send-ийн мэдээлэл авч чадсангүй.' });
    }
  }

  async getUserGamePasses(req, res) {
    if (!req.session.userId) {
      return res.status(401).json({ success: false, error: 'Эхлээд Roblox аккаунтаа холбоно уу.' });
    }

    try {
      const gamePasses = await new Promise((resolve, reject) => {
        this.dbHelpers.getGamePassesByUserId(req.session.userId, (error, result) => {
          if (error) reject(error);
          else resolve(result);
        });
      });

      res.json({ success: true, gamePasses });
    } catch (error) {
      console.error('Get user game passes error:', error);
      res.status(500).json({ success: false, error: 'Game Pass жагсаалтыг авч чадсангүй.' });
    }
  }
}

module.exports = GamePassController;

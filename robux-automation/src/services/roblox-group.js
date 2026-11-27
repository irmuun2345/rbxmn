const crypto = require('crypto');
const axios = require('axios');
const { generateTotp } = require('./totp');

const GROUPS_URL = 'https://groups.roblox.com/v1/groups';
const USER_GROUPS_URL = 'https://groups.roblox.com/v2/users';
const AUTH_USER_URL = 'https://users.roblox.com/v1/users/authenticated';
const ECONOMY_URL = 'https://economy.roblox.com/v1/groups';
const TICKET_URL = 'https://auth.roblox.com/v1/authentication-ticket';
const LOGOUT_URL = 'https://auth.roblox.com/v2/logout';
const TWO_STEP_URL = 'https://twostepverification.roblox.com/v1/users';
const CHALLENGE_CONTINUE_URL = 'https://apis.roblox.com/challenge/v1/continue';
const GAME_PASS_PURCHASE_URL = 'https://apis.roblox.com/game-passes/v1/game-passes';

// Roblox names the challenge type in a response header. Two can be answered
// without a human in the room: 2-step verification (with the stored seed),
// and "chef", a browser-integrity check that roblox.com answers on a game
// pass purchase by simply repeating the request with the challenge headers.
const TWO_STEP_CHALLENGE = 'twostepverification';
const CHEF_CHALLENGE = 'chef';

// Refusals a second attempt cannot change — retrying them is pointless.
const PERMANENT_REFUSALS = new Set([
  'InsufficientFunds', 'AlreadyOwned', 'PriceChanged', 'NotForSale', 'ProductNotForSale'
]);

// Roblox rotates the CSRF token roughly every few minutes. Refreshing a
// little early is free; being caught with a stale one costs a round trip.
const CSRF_TTL_MS = 4 * 60 * 1000;

const REQUEST_TIMEOUT_MS = 15000;

function cookieHeader(cookie) {
  return { Cookie: `.ROBLOSECURITY=${cookie}` };
}

// The cache is keyed by a hash rather than the cookie itself so the bot's
// credential never ends up in a map key that could be dumped in a heap
// snapshot or an error message.
function cookieKey(cookie) {
  return crypto.createHash('sha256').update(String(cookie)).digest('hex');
}

const csrfCache = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Roblox rate-limits aggressively and drops connections under load. Read-only
// calls are safe to retry; nothing that moves Robux ever goes through here.
async function withRetry(operation, { attempts = 3, baseDelayMs = 400 } = {}) {
  let lastError;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const status = error.response?.status;

      // 4xx other than 429 is a real answer — retrying just repeats it.
      if (status && status !== 429 && status < 500) throw error;
      if (attempt === attempts - 1) break;

      await sleep(baseDelayMs * 2 ** attempt);
    }
  }

  throw lastError;
}

class RobloxGroup {
  // Roblox's classic APIs require a CSRF token on any state-changing request,
  // and the way to obtain one is to make a request without it and read the
  // token out of the 403 response header.
  //
  // Which endpoint you pick for that matters more than it looks. This used to
  // POST to /v2/logout, which returns the token *because it refuses* — but if
  // that call ever succeeded it would invalidate the bot's .ROBLOSECURITY
  // cookie and halt every delivery until someone re-entered it by hand. The
  // whole mechanism depended on a request failing.
  //
  // /v1/authentication-ticket answers with the same 403-plus-token, and its
  // success case is harmless: it mints a short-lived ticket nobody reads.
  // Logout remains as a fallback only because it is known to work against the
  // live API, and its success case is now treated as the emergency it is.
  static async fetchCsrfToken(cookie) {
    const attempt = async (url) => {
      try {
        const response = await axios.post(url, null, {
          headers: cookieHeader(cookie),
          timeout: REQUEST_TIMEOUT_MS
        });
        // A 2xx means no token was ever handed back. For logout that also
        // means the bot is now signed out, so say so loudly — the symptom
        // otherwise is every delivery failing at once with no explanation.
        if (url === LOGOUT_URL) {
          console.error(
            'CRITICAL: Roblox accepted the logout used for CSRF acquisition. '
            + 'The bot cookie is now invalid and must be replaced in the admin dashboard.'
          );
          csrfCache.delete(cookieKey(cookie));
        }
        return response.headers?.['x-csrf-token'] || null;
      } catch (error) {
        const token = error.response?.headers?.['x-csrf-token'] || null;
        if (!token) {
          // What Roblox actually said, so the next failure is diagnosable
          // from the logs. Never the cookie.
          const body = error.response?.data;
          console.error(
            `CSRF fetch via ${url} returned no token: status ${error.response?.status || error.code || 'none'}`,
            typeof body === 'string' ? body.slice(0, 200) : JSON.stringify(body || {}).slice(0, 200)
          );
        }
        return token;
      }
    };

    const token = (await attempt(TICKET_URL)) || (await attempt(LOGOUT_URL));
    if (token) return token;

    // Marked so callers can tell "we never got as far as the real request"
    // apart from "the real request failed" — see sendPayout.
    throw Object.assign(
      new Error('Roblox CSRF token авах хүсэлт хүлээгдээгүй хариу буцаалаа.'),
      { csrfFailure: true }
    );
  }

  static async getCsrfToken(cookie, { forceRefresh = false } = {}) {
    const key = cookieKey(cookie);
    const cached = csrfCache.get(key);

    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CSRF_TTL_MS) {
      return cached.token;
    }

    const token = await this.fetchCsrfToken(cookie);
    csrfCache.set(key, { token, fetchedAt: Date.now() });
    return token;
  }

  // A 2-step verification demand, read off the response headers Roblox
  // attaches to the 403. Returns null for an ordinary 403.
  static readChallenge(error) {
    const headers = error?.response?.headers || {};
    const id = headers['rblx-challenge-id'];
    const metadata = headers['rblx-challenge-metadata'];
    if (!id || !metadata) return null;

    return {
      id,
      type: String(headers['rblx-challenge-type'] || '').toLowerCase(),
      metadata
    };
  }

  // Answers a 2-step challenge with a code this process generates, and returns
  // the headers that let the refused request through on a second attempt.
  //
  // Every failure in here is flagged `preflight`, and that is a statement
  // about Roblox rather than a convenience: a challenge is raised at the
  // authorisation gate, before the handler behind it runs. The payout that
  // triggered this was refused, not applied. So whatever goes wrong while
  // answering, no Robux moved, and the order is safe to return to the queue.
  static async solveChallenge(challenge, cookie, totpSecret, csrfToken) {
    if (challenge.type === CHEF_CHALLENGE) {
      return this.answerChefChallenge(challenge, cookie, csrfToken);
    }
    if (challenge.type !== TWO_STEP_CHALLENGE) {
      throw Object.assign(
        new Error(`Roblox дэмжигдээгүй challenge шаардлаа (${challenge.type || 'тодорхойгүй'}).`),
        { code: 'UNSUPPORTED_CHALLENGE', preflight: true }
      );
    }
    if (!totpSecret) {
      throw Object.assign(
        new Error('Bot аккаунт 2FA код шаардаж байна. Админ хэсэгт authenticator секретийг оруулна уу.'),
        { code: 'TOTP_NOT_CONFIGURED', preflight: true }
      );
    }

    let metadata;
    try {
      metadata = JSON.parse(Buffer.from(challenge.metadata, 'base64').toString('utf8'));
    } catch {
      throw Object.assign(
        new Error('Roblox-ийн challenge мэдээллийг уншиж чадсангүй.'),
        { code: 'CHALLENGE_METADATA_UNREADABLE', preflight: true }
      );
    }

    // The outer `rblx-challenge-id` and the inner `challengeId` are different
    // identifiers for the same demand, and the two endpoints below want
    // different ones. Mixing them up produces a 400 that reads like a bad code.
    const userId = metadata.userId;
    const twoStepChallengeId = metadata.challengeId;
    // Which 2FA method the account uses — only an authenticator app can be
    // answered automatically. Logged (never any code or secret) because "code
    // rejected" otherwise looks identical for a wrong seed and an email-2FA bot.
    console.warn(`2FA challenge for bot user ${userId}: mediaType=${metadata.mediaType || metadata.challengeMediaType || 'unknown'}`);
    if (!userId || !twoStepChallengeId) {
      throw Object.assign(
        new Error('Roblox-ийн challenge мэдээлэл дутуу байна.'),
        { code: 'CHALLENGE_METADATA_INCOMPLETE', preflight: true }
      );
    }

    const authHeaders = { ...cookieHeader(cookie), 'X-CSRF-TOKEN': csrfToken };

    try {
      // A code is only valid for its own 30-second window, and a server clock
      // a minute out would otherwise fail every payout forever with an error
      // that says nothing about clocks. One retry against the previous window
      // costs a round trip and covers the realistic drift.
      let verification = null;
      for (const offsetSteps of [0, -1]) {
        try {
          const response = await axios.post(
            `${TWO_STEP_URL}/${encodeURIComponent(userId)}/challenges/authenticator/verify`,
            {
              challengeId: twoStepChallengeId,
              actionType: 'Generic',
              code: generateTotp(totpSecret, { offsetSteps })
            },
            { headers: authHeaders, timeout: REQUEST_TIMEOUT_MS }
          );
          verification = response.data?.verificationToken || null;
          if (verification) break;
        } catch (error) {
          // A rejected code is the only thing worth a second window. Anything
          // else — a malformed secret, a network failure — repeats identically.
          if (offsetSteps !== 0 || error.response?.status !== 400) throw error;
        }
      }

      if (!verification) {
        throw Object.assign(
          new Error('Roblox 2FA кодыг хүлээж авсангүй. Серверийн цаг эсвэл секретийг шалгана уу.'),
          { code: 'TWO_STEP_REJECTED', preflight: true }
        );
      }

      // Roblox wants this object twice over: as a JSON string in the continue
      // body, and base64 of the same JSON in the header on the retry.
      const continuation = JSON.stringify({
        verificationToken: verification,
        challengeId: twoStepChallengeId,
        actionType: 'Generic'
      });

      await axios.post(
        CHALLENGE_CONTINUE_URL,
        {
          challengeId: challenge.id,
          challengeType: TWO_STEP_CHALLENGE,
          challengeMetadata: continuation
        },
        { headers: authHeaders, timeout: REQUEST_TIMEOUT_MS }
      );

      return {
        'rblx-challenge-id': challenge.id,
        'rblx-challenge-type': TWO_STEP_CHALLENGE,
        'rblx-challenge-metadata': Buffer.from(continuation).toString('base64')
      };
    } catch (error) {
      if (error.preflight) throw error;

      // Reached only when the verify or continue call itself failed. The
      // original request was still refused at the gate, so this is every bit
      // as never-sent as the checks above.
      //
      // Roblox's own words are the only thing that separates the causes here
      // — a rejected code, a challenge that expired between being issued and
      // being answered, and a seed for the wrong account all arrive as the
      // same generic failure otherwise. The retry loop above rethrows on the
      // second window regardless of status, so even an ordinary wrong code
      // lands in this branch. Both are carried: the console line for a live
      // tail, and `response` so the reason is persisted with the order rather
      // than living only in a log that has already scrolled past.
      const status = error.response?.status;
      const body = error.response?.data;
      console.error(
        '2FA challenge failed:',
        status ? `HTTP ${status}` : error.code || 'no response',
        body ? JSON.stringify(body).slice(0, 400) : error.message
      );

      // Roblox code 10: the six digits were wrong for both clock windows tried.
      // The seed stored here is not the one the bot's authenticator uses.
      const wrongCode = (body?.errors || []).some((e) => e?.code === 10);
      throw Object.assign(
        new Error(wrongCode
          ? 'Bot-ийн 2FA код таарсангүй: хадгалсан authenticator секрет bot аккаунтын одоогийн authenticator-тай таарахгүй байна. Admin → Групп хэсэгт зөв секретийг оруулна уу.'
          : 'Bot-ийн 2FA баталгаажуулалт амжилтгүй боллоо.'),
        {
          code: 'TWO_STEP_FAILED',
          preflight: true,
          cause: error,
          response: error.response
        }
      );
    }
  }

  // The "chef" challenge, as roblox.com answered it on a game pass purchase
  // (captured 2026-11-18): the metadata carries an empty script and
  // sharedParameters.useContinueMode=false, and the browser simply repeated
  // the request with rblx-challenge-id / -type: chef / -metadata set to
  // base64 of { userId, challengeId, browserTrackerId } — and got 200.
  //
  // If Roblox ever asks for continue mode, the continue call is made first,
  // as for 2FA. Everything here is flagged preflight: a challenge is raised at
  // the gate, so the purchase it interrupted was not applied.
  static async answerChefChallenge(challenge, cookie, csrfToken) {
    let metadata;
    try {
      metadata = JSON.parse(Buffer.from(challenge.metadata, 'base64').toString('utf8'));
    } catch {
      throw Object.assign(new Error('Roblox-ийн challenge мэдээллийг уншиж чадсангүй.'), {
        code: 'CHALLENGE_METADATA_UNREADABLE', preflight: true
      });
    }

    const answer = JSON.stringify({
      userId: metadata.userId,
      challengeId: metadata.challengeId || challenge.id,
      browserTrackerId: metadata.browserTrackerId
    });

    if (metadata.sharedParameters?.useContinueMode) {
      try {
        await axios.post(
          CHALLENGE_CONTINUE_URL,
          { challengeId: challenge.id, challengeType: CHEF_CHALLENGE, challengeMetadata: answer },
          { headers: { ...cookieHeader(cookie), 'X-CSRF-TOKEN': csrfToken }, timeout: REQUEST_TIMEOUT_MS }
        );
      } catch (error) {
        console.error('chef challenge continue failed:', error.response?.status, JSON.stringify(error.response?.data || {}).slice(0, 300));
        throw Object.assign(new Error('Roblox-ийн аюулгүй байдлын шалгалтыг (chef) давж чадсангүй.'), {
          code: 'CHEF_FAILED', preflight: true
        });
      }
    }

    return {
      'rblx-challenge-id': challenge.id,
      'rblx-challenge-type': CHEF_CHALLENGE,
      'rblx-challenge-metadata': Buffer.from(answer).toString('base64')
    };
  }

  // Wraps a state-changing call so a stale cached token, or a 2FA demand,
  // costs one retry instead of a stranded order.
  //
  // The safety argument for retrying at all: a 403 carrying a fresh
  // x-csrf-token — or a challenge header — means Roblox rejected the request
  // at an authorisation gate, before the handler ran. Nothing was applied, so
  // re-sending cannot double-apply. Any other failure is NOT retried here —
  // see sendPayout.
  //
  // Each of the two conditions is answered at most once, so a request that
  // keeps being refused stops after three attempts instead of looping.
  static async withCsrf(cookie, send, { totpSecret = null, tokenFromRequest = false } = {}) {
    let token;
    try {
      token = await this.getCsrfToken(cookie);
    } catch (error) {
      // Opt-in: group payouts keep the old behaviour, where a failed prefetch
      // is a clean "nothing was sent" that sendPayout's caller relies on.
      if (!error.csrfFailure || !tokenFromRequest) throw error;
      // The helper endpoints would not hand out a token. The real request
      // will: sent without one, Roblox refuses it at the CSRF gate — before
      // anything is applied — and puts a fresh token on the 403, which the
      // loop below adopts and retries with. Same safety argument as a
      // rotated token.
      console.warn('CSRF prefetch failed; obtaining the token from the request itself.');
      token = '';
    }
    let challengeHeaders = {};
    let csrfRetried = false;
    // Up to two: a game pass purchase can meet the "chef" check and then a
    // 2-step verification demand on the same request.
    let challengesSolved = 0;

    for (;;) {
      try {
        return await send(token, challengeHeaders);
      } catch (error) {
        if (error.response?.status !== 403) throw error;

        // A 403 that carries a challenge very often carries a rotated
        // x-csrf-token as well, and the challenge endpoints reject the old
        // one outright — before they ever look at the six-digit code. Read
        // once, up front, so both branches below start from the freshest
        // token Roblox has given us.
        //
        // Ordering mattered here: solving the challenge with the stale token
        // failed as "XSRF token invalid", which surfaced to the admin as a
        // 2FA failure blaming the server clock and the authenticator seed —
        // neither of which was ever wrong.
        const rotated = error.response?.headers?.['x-csrf-token'];
        if (rotated) {
          token = rotated;
          csrfCache.set(cookieKey(cookie), { token, fetchedAt: Date.now() });
        }

        const challenge = this.readChallenge(error);
        if (challenge && challengesSolved < 2) {
          challengeHeaders = await this.solveChallenge(challenge, cookie, totpSecret, token);
          challengesSolved += 1;
          continue;
        }

        // The token was already adopted above; this branch only decides
        // whether a plain rotation is worth one more attempt.
        if (rotated && !csrfRetried) {
          csrfRetried = true;
          continue;
        }

        throw error;
      }
    }
  }

  static async getAuthenticatedBotUser(cookie) {
    const response = await withRetry(() => axios.get(AUTH_USER_URL, {
      headers: cookieHeader(cookie),
      timeout: REQUEST_TIMEOUT_MS
    }));
    if (!response.data?.id || !response.data?.name) {
      throw new Error('Roblox bot аккаунтын мэдээлэл олдсонгүй. Cookie шалгана уу.');
    }
    return { robloxId: String(response.data.id), username: response.data.name };
  }

  // Does the bot account own this game pass? Asked with the bot's own login,
  // about the bot's own inventory — the account that pays is the account
  // whose ownership matters. Replaces the Open Cloud inventory lookup, which
  // needed a separate API key and ROBLOX_SELLER_USER_ID that could (and after
  // the handover did) point at an account other than the bot.
  static async botOwnsGamePass(cookie, botRobloxId, gamePassId) {
    const response = await withRetry(() => axios.get(
      `https://inventory.roblox.com/v1/users/${encodeURIComponent(botRobloxId)}`
        + `/items/GamePass/${encodeURIComponent(gamePassId)}/is-owned`,
      { headers: cookieHeader(cookie), timeout: REQUEST_TIMEOUT_MS }
    ));
    if (typeof response.data !== 'boolean') {
      throw new Error('Roblox inventory хариу ойлгомжгүй байна.');
    }
    return response.data;
  }

  // The owner comes back alongside the name because it is the one fact that
  // decides whether a group can be paid out from at all: Roblox lets only the
  // group's owner spend its funds, so a group configured here that the bot
  // does not own can never deliver an order, however healthy it otherwise
  // looks from the outside.
  static async getGroupInfo(groupId) {
    const response = await withRetry(() => axios.get(
      `${GROUPS_URL}/${encodeURIComponent(groupId)}`,
      { timeout: REQUEST_TIMEOUT_MS }
    ));
    const owner = response.data?.owner || null;
    return {
      groupId: String(groupId),
      name: response.data?.name || null,
      ownerId: owner?.userId ? String(owner.userId) : null,
      ownerUsername: owner?.username || null
    };
  }

  // The group's spendable Robux. Checked before a payout so "the group is
  // empty" is discovered *before* anything is sent — which keeps the order
  // safely retryable instead of stranding it in FULFILLMENT_PROCESSING.
  static async getGroupFunds(groupId, cookie) {
    const response = await withRetry(() => axios.get(
      `${ECONOMY_URL}/${encodeURIComponent(groupId)}/currency`,
      { headers: cookieHeader(cookie), timeout: REQUEST_TIMEOUT_MS }
    ));
    const robux = Number(response.data?.robux);
    return Number.isFinite(robux) ? robux : null;
  }

  // Public, cookie-free membership check — catches buyers who already joined
  // (this order or an earlier one) so we don't wait forever on a join
  // request that will never appear.
  static async isGroupMember(groupId, robloxUserId) {
    const response = await withRetry(() => axios.get(
      `${USER_GROUPS_URL}/${encodeURIComponent(robloxUserId)}/groups/roles`,
      { timeout: REQUEST_TIMEOUT_MS }
    ));
    const memberships = response.data?.data || [];
    return memberships.some((entry) => String(entry.group?.id) === String(groupId));
  }

  static async getJoinRequest(groupId, robloxUserId, cookie) {
    try {
      const response = await withRetry(() => axios.get(
        `${GROUPS_URL}/${encodeURIComponent(groupId)}/join-requests/users/${encodeURIComponent(robloxUserId)}`,
        { headers: cookieHeader(cookie), timeout: REQUEST_TIMEOUT_MS }
      ));
      return response.data || null;
    } catch (error) {
      const status = error.response?.status;
      if (status === 400 || status === 404) return null;

      // 401/403 here does not mean "no request pending" — it is Roblox saying
      // this account may not read the group's join requests. For an account
      // that is supposed to run the group that means one of two things: the
      // cookie is dead, or the configured group is not the bot's to manage.
      // Left as a bare axios error it reaches the admin as an unexplained
      // "try again", so it is named and marked never-sent.
      if (status === 401 || status === 403) {
        throw Object.assign(
          new Error(
            'Bot аккаунт энэ группын нэгдэх хүсэлтийг харах эрхгүй байна. '
            + 'Группын ID бот эзэмшдэг групп мөн эсэх, cookie хүчинтэй эсэхийг шалгана уу.'
          ),
          { code: 'GROUP_PERMISSION_DENIED', preflight: true, status }
        );
      }
      throw error;
    }
  }

  static async acceptJoinRequest(groupId, robloxUserId, cookie, totpSecret = null) {
    return this.withCsrf(cookie, (csrfToken, challengeHeaders) => axios.post(
      `${GROUPS_URL}/${encodeURIComponent(groupId)}/join-requests/users/${encodeURIComponent(robloxUserId)}`,
      {},
      {
        headers: { ...cookieHeader(cookie), 'X-CSRF-TOKEN': csrfToken, ...challengeHeaders },
        timeout: REQUEST_TIMEOUT_MS
      }
    ), { totpSecret });
  }

  // Every payout this system sends passes through here, so the argument check
  // is not paranoia: `delivered_robux || price` upstream would quietly become
  // NaN if both were ever null, and Roblox's own validation is not something
  // to find out about after the fact.
  static assertPayableAmount(amount) {
    const value = Number(amount);
    if (!Number.isInteger(value) || value < 1) {
      throw Object.assign(
        new Error(`Payout дүн буруу байна (${amount}).`),
        { code: 'INVALID_PAYOUT_AMOUNT', preflight: true }
      );
    }
    // A single order in this storefront is a Robux package, not a fortune. A
    // value above this means a pricing or migration bug upstream, and the
    // right response is to refuse rather than to wire it to Roblox.
    if (value > 1000000) {
      throw Object.assign(
        new Error(`Payout дүн хэтэрхий их байна (${value}).`),
        { code: 'PAYOUT_AMOUNT_TOO_LARGE', preflight: true }
      );
    }
    return value;
  }

  // Sends group funds. Errors carry two flags the caller depends on:
  //
  //   preflight: true  — we never sent the payout body. No Robux moved, so
  //                      the order is safe to return to the queue.
  //   csrfFailure      — same guarantee, raised while acquiring the token.
  //
  // Anything else is ambiguous by construction: once the request is on the
  // wire, a timeout or a 5xx cannot tell us whether Roblox applied it. Those
  // errors deliberately carry neither flag, and the caller strands the order
  // for a human rather than risk paying twice.
  static async sendPayout(groupId, robloxUserId, amount, cookie, totpSecret = null) {
    const payable = this.assertPayableAmount(amount);

    const recipientId = Number(robloxUserId);
    if (!Number.isInteger(recipientId) || recipientId < 1) {
      throw Object.assign(
        new Error(`Хүлээн авагчийн Roblox ID буруу байна (${robloxUserId}).`),
        { code: 'INVALID_RECIPIENT', preflight: true }
      );
    }

    // Preflight: refuse rather than send a payout the group cannot cover.
    // A funds lookup that itself fails is not treated as fatal — it is a
    // convenience, and Roblox remains the authority on whether it can pay.
    let funds = null;
    try {
      funds = await this.getGroupFunds(groupId, cookie);
    } catch (error) {
      console.warn(`Could not read group ${groupId} balance before payout:`, error.message);
    }

    if (funds !== null && funds < payable) {
      throw Object.assign(
        new Error(`Группын үлдэгдэл хүрэлцэхгүй байна (${funds} Robux / ${payable} Robux шаардлагатай).`),
        { code: 'INSUFFICIENT_GROUP_FUNDS', preflight: true, available: funds, required: payable }
      );
    }

    return this.withCsrf(cookie, (csrfToken, challengeHeaders) => axios.post(
      `${GROUPS_URL}/${encodeURIComponent(groupId)}/payouts`,
      {
        PayoutType: 'FixedAmount',
        Recipients: [{ recipientId, recipientType: 'User', amount: payable }]
      },
      {
        headers: { ...cookieHeader(cookie), 'X-CSRF-TOKEN': csrfToken, ...challengeHeaders },
        timeout: REQUEST_TIMEOUT_MS
      }
    ), { totpSecret });
  }

  // Buys a Game Pass as the bot.
  //
  // This exists because a pass created by a buyer often has no page the seller
  // can open — the web route answers 404 to everyone except the pass's own
  // creator — so "the admin goes and clicks Buy" is not a step that can be
  // relied on. Nothing about the purchase needs that page, though: it is the
  // same call the Roblox client makes behind an in-experience purchase prompt,
  // which is how games like Pls Donate sell passes nobody ever visits a page
  // for.
  //
  // The request is the one roblox.com's own Store tab sends (captured
  // 2026-11-18): POST /game-passes/v1/game-passes/{gamePassId}/purchase with
  // { expectedPrice, idempotencyKey }. The older economy.roblox.com
  // /v1/purchases/products/{productId} call answers "Invalid arguments" for
  // passes since Roblox's May 2026 change.
  //
  // expectedPrice is not decoration: Roblox refuses the charge if the pass
  // price moved since we read it, which stops a buyer raising their pass to
  // 100,000 Robux between ordering and delivery. It comes from the order row.
  // The seller is checked by the caller before this runs (the pass must belong
  // to the buyer on the order).
  //
  // idempotencyKey: the same key for the same order every time, so a second
  // press of "deliver", or a retry after a timeout, is recognised by Roblox as
  // the same purchase rather than a second charge.
  //
  // The id in that URL is the pass's PRODUCT id (product-info's ProductId),
  // not the game pass id — despite the path saying "game-passes". Confirmed
  // 2026-11-21 from roblox.com's own Buy button: pass 2094977044 was bought via
  // /game-passes/3734075731/purchase. Sending the game pass id gets 200 with
  // purchased:false, reason ApplicationError, price 0 ("An error occured...").
  static async buyGamePass({ gamePassId, productId, expectedPrice, idempotencyKey, cookie, totpSecret = null }) {
    const passId = String(productId || '');
    const price = Number(expectedPrice);

    if (!/^\d+$/.test(passId) || passId === '0') {
      throw Object.assign(new Error(`Game Pass-ийн product ID олдсонгүй (pass ${gamePassId}).`), {
        code: 'INVALID_PRODUCT', preflight: true
      });
    }
    if (!Number.isInteger(price) || price < 1) {
      throw Object.assign(new Error(`Game Pass-ийн үнэ буруу байна (${expectedPrice}).`), {
        code: 'INVALID_PRICE', preflight: true
      });
    }
    const key = idempotencyKey || crypto.randomUUID();

    let result = await this.sendGamePassPurchase({ passId, price, key, cookie, totpSecret });

    // A per-order key protects against a double charge when a timeout leaves
    // the outcome unknown. But Roblox remembers the *result* under that key,
    // so once a purchase is definitively refused ("No Robux have been
    // removed"), every later press would just replay the stored refusal. A
    // refusal is a settled answer: nothing was charged, so one fresh attempt
    // under a new key cannot double-charge.
    if (result.purchased !== true && idempotencyKey && !PERMANENT_REFUSALS.has(result.reason)) {
      console.warn(
        `Game pass ${passId} refused under the order key (${result.reason || 'no reason'}); retrying once with a fresh key.`
      );
      result = await this.sendGamePassPurchase({ passId, price, key: crypto.randomUUID(), cookie, totpSecret });
    }

    // Roblox answers 200 for a refused purchase and names the reason in the
    // body, so the status code alone would report every failure as a success.
    if (result.purchased !== true) {
      throw Object.assign(
        new Error(`Roblox худалдан авалтыг зөвшөөрсөнгүй: ${result.errorMsg || result.reason || 'тодорхойгүй шалтгаан'}.`),
        { code: 'PURCHASE_REFUSED', reason: result.reason || null, purchaseResult: result }
      );
    }

    return result;
  }

  static async sendGamePassPurchase({ passId, price, key, cookie, totpSecret }) {
    let response;
    try {
      response = await this.withCsrf(cookie, (csrfToken, challengeHeaders) => axios.post(
        `${GAME_PASS_PURCHASE_URL}/${encodeURIComponent(passId)}/purchase`,
        { expectedPrice: price, idempotencyKey: key },
        {
          headers: {
            ...cookieHeader(cookie),
            ...(csrfToken ? { 'X-CSRF-TOKEN': csrfToken } : {}),
            ...challengeHeaders
          },
          timeout: REQUEST_TIMEOUT_MS
        }
      ), { totpSecret, tokenFromRequest: true });
    } catch (error) {
      const status = error.response?.status;
      console.error(
        `Game pass purchase request failed: status ${status || error.code || 'none'}`,
        JSON.stringify(error.response?.data || {}).slice(0, 300)
      );
      // 401: the .ROBLOSECURITY cookie is not a live login. Refused before
      // anything was charged.
      if (status === 401) {
        throw Object.assign(
          new Error('Bot аккаунтын Roblox нэвтрэлт (.ROBLOSECURITY) хүчингүй байна. Admin → Групп хэсэгт bot-ын cookie-г шинэчилнэ үү.'),
          { code: 'BOT_COOKIE_INVALID', preflight: true }
        );
      }
      throw error;
    }

    const result = response.data || {};
    console.log(`Game pass ${passId} purchase response:`, JSON.stringify(result).slice(0, 300));
    return result;
  }

  // The group's recent payout ledger, straight from Roblox.
  //
  // This is what turns "go and check the group's payout history yourself"
  // into something the dashboard can answer. Fetched once and matched against
  // many orders, because an admin looking at a stalled queue wants one API
  // call, not one per row.
  //
  // Returns null — never [] — when the ledger could not be read. The
  // difference matters enormously downstream: [] means "Roblox says no payout
  // happened", null means "we don't know", and only the first is safe to act
  // on.
  static async getRecentPayouts(groupId, cookie) {
    try {
      const response = await withRetry(() => axios.get(
        `${ECONOMY_URL}/${encodeURIComponent(groupId)}/transactions`,
        {
          headers: cookieHeader(cookie),
          params: { transactionType: 'GroupPayout', limit: 100, sortOrder: 'Desc' },
          timeout: REQUEST_TIMEOUT_MS
        }
      ));

      const entries = response.data?.data;
      return Array.isArray(entries) ? entries : null;
    } catch (error) {
      console.warn(`Could not read payout history for group ${groupId}:`, error.message);
      return null;
    }
  }

  // Pure matcher over a ledger from getRecentPayouts. Kept separate from the
  // fetch so it can be reasoned about — and tested — without a network call.
  //
  // Roblox's transaction shape has drifted between API versions, hence the
  // fallbacks on every field. A payout we can't parse is reported as "not
  // found" rather than guessed at, which fails towards asking a human.
  static matchPayout(entries, robloxUserId, amount, { sinceMs = 24 * 60 * 60 * 1000 } = {}) {
    if (!Array.isArray(entries)) return null;

    const cutoff = Date.now() - sinceMs;
    const target = Number(amount);

    return entries.some((entry) => {
      const recipient = entry.agent?.id ?? entry.recipient?.id ?? entry.targetId;
      if (String(recipient) !== String(robloxUserId)) return false;

      // Roblox reports a payout as negative from the group's side, so compare
      // magnitudes rather than signs.
      const paid = Math.abs(Number(entry.currency?.amount ?? entry.amount));
      if (paid !== target) return false;

      const at = new Date(entry.created ?? entry.date ?? 0).getTime();
      return Number.isNaN(at) ? false : at >= cutoff;
    });
  }
}

module.exports = RobloxGroup;

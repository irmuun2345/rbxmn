const crypto = require('crypto');

// Where a same-tab sign-in lands afterwards. It comes from the client, so it is
// held to a plain same-site path: a leading single slash, nothing that a
// browser would read as another host (`//evil`, `/\evil`), no control
// characters. Anything else falls back to the workspace.
const DEFAULT_RETURN = '/app#buy';
function safeReturnPath(value) {
  if (typeof value !== 'string' || value.length > 200) return DEFAULT_RETURN;
  if (!/^\/(?![/\\])[A-Za-z0-9\-._~/?#=&%]*$/.test(value)) return DEFAULT_RETURN;
  return value;
}

// '/app#buy' -> '/app?login=failed#buy'. The marker goes before any #hash,
// where the browser will send it as a query rather than swallow it.
function withLoginFailed(path) {
  const hashAt = path.indexOf('#');
  const base = hashAt < 0 ? path : path.slice(0, hashAt);
  const hash = hashAt < 0 ? '' : path.slice(hashAt);
  return `${base}${base.includes('?') ? '&' : '?'}login=failed${hash}`;
}

class AuthController {
  constructor(dbHelpers, RobloxAuth) {
    this.dbHelpers = dbHelpers;
    this.RobloxAuth = RobloxAuth;
    this.oauthGrants = new Map();
  }

  getSession(sessionId) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getSessionById(sessionId, (err, session) => {
        if (err) reject(err);
        else resolve(session);
      });
    });
  }

  saveSession(sessionId, userId, sessionData, expiresAt) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.createSession(
        sessionId,
        userId,
        JSON.stringify(sessionData),
        expiresAt,
        (err, result) => {
          if (err) reject(err);
          else resolve(result);
        }
      );
    });
  }

  getUserByRobloxId(robloxId) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.getUserByRobloxId(robloxId, (err, user) => {
        if (err) reject(err);
        else resolve(user);
      });
    });
  }

  createUser(username, robloxId) {
    return new Promise((resolve, reject) => {
      this.dbHelpers.createUser(username, robloxId, (err, user) => {
        if (err) reject(err);
        else resolve(user);
      });
    });
  }

  async generateQRCode(req, res) {
    try {
      const sessionId = crypto.randomBytes(24).toString('base64url');
      const state = `${sessionId}.${crypto.randomBytes(32).toString('base64url')}`;
      const requestOrigin = `${req.protocol}://${req.get('host')}`;
      const redirectUri = `${requestOrigin}/auth/roblox/callback`;
      const oauthRequest = await this.RobloxAuth.createOAuthRequest({ state, redirectUri });
      const expiresAt = Date.now() + 10 * 60 * 1000;

      await this.saveSession(sessionId, null, {
        status: 'pending',
        state,
        codeVerifier: oauthRequest.codeVerifier,
        redirectUri: oauthRequest.redirectUri,
        // The site the visitor started on. ROBLOX_OAUTH_REDIRECT_URI can name
        // a different host (it named the *.vercel.app one while the shop ran
        // on rbx.mn), and a callback on the wrong host never sees the
        // visitor's cookie. The callback hops back here before finishing.
        origin: requestOrigin
      }, expiresAt);

      // ?mode=redirect: the page is about to send this same tab to Roblox, so
      // the callback will arrive carrying this browser's cookie. Remembering
      // which handshake that is lets the callback sign the browser in and send
      // it straight back — no second tab, no "close this window". That is the
      // path a buyer on a phone needs.
      //
      // A QR handshake is deliberately not marked: the callback for it runs on
      // whatever device scanned the code, and must not sign *that* browser in.
      if (req.query && req.query.mode === 'redirect' && req.session) {
        req.session.oauthReturn = {
          sessionId,
          next: safeReturnPath(req.query.next)
        };
      }

      res.json({
        success: true,
        sessionId,
        qrCode: oauthRequest.qrCode,
        authorizationUrl: oauthRequest.authorizationUrl,
        expiresIn: 600
      });
    } catch (error) {
      if (error.code !== 'ROBLOX_OAUTH_NOT_CONFIGURED') {
        console.error('QR code generation error:', error);
      }
      res.status(error.code === 'ROBLOX_OAUTH_NOT_CONFIGURED' ? 503 : 500).json({
        success: false,
        error: error.code === 'ROBLOX_OAUTH_NOT_CONFIGURED'
          ? error.message
          : 'Roblox баталгаажуулалтын хүсэлт үүсгэж чадсангүй.'
      });
    }
  }

  // Turns a finished handshake into a signed-in session on this request, and
  // spends the handshake. Shared by the poll (QR on another device) and the
  // callback (same-tab sign-in). Returns the universes the grant covers.
  //
  // consume: false signs this browser in without spending the handoff or the
  // grant, for a callback whose QR is still being polled by another screen.
  async establishLogin(req, sessionId, sessionData, handoffExpiresAt, { consume = true } = {}) {
    const grant = this.oauthGrants.get(sessionId);

    // The session id is rotated at the privilege change, so nothing planted in
    // the pre-login session survives into the logged-in one. The poll runs
    // every couple of seconds, so a browser already signed in as this user is
    // left alone rather than handed a new cookie on every duplicate poll.
    // regenerate() empties req.session, so anything worth keeping has to be
    // read out first and written back after.
    if (req.session.userId !== sessionData.localUserId) {
      // An admin who also signs in as a customer in the same browser (to test
      // the shop) keeps their dashboard login. It is carried across the new
      // session id, so rotating the id still protects against fixation.
      // So are the orders placed from this browser before signing in.
      const { adminId, adminUsername, guestKey, guest } = req.session;
      await new Promise((resolve, reject) => {
        req.session.regenerate((error) => (error ? reject(error) : resolve()));
      });
      if (adminId) {
        req.session.adminId = adminId;
        req.session.adminUsername = adminUsername;
      }
      if (guestKey) req.session.guestKey = guestKey;
      if (guest) req.session.guest = guest;
    }

    if (grant && grant.expiresAt > Date.now()) {
      req.session.robloxAccessToken = grant.accessToken;
      req.session.robloxAccessTokenExpiresAt = grant.expiresAt;
      // Kept server-side only (the session row), never sent to the browser.
      // Renews the 15-minute access token — see services/roblox-token.js.
      req.session.robloxRefreshToken = grant.refreshToken || null;
      req.session.authorizedUniverseIds = grant.authorizedUniverseIds;
      if (consume) this.oauthGrants.delete(sessionId);
    }

    req.session.userId = sessionData.localUserId;
    req.session.username = sessionData.username;

    await new Promise((resolve, reject) => {
      req.session.save((error) => (error ? reject(error) : resolve()));
    });

    // Spend the handoff only once the login it produced is durably stored.
    // Doing it earlier would risk burning the code on a request that then
    // failed to save, stranding a user who did nothing wrong.
    if (consume && !sessionData.consumed) {
      await this.saveSession(
        sessionId,
        sessionData.localUserId,
        { ...sessionData, consumed: true },
        handoffExpiresAt
      );
    }

    return req.session.authorizedUniverseIds || [];
  }

  async checkAuthStatus(req, res) {
    try {
      const { sessionId } = req.params;

      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'Session ID шаардлагатай.'
        });
      }

      const session = await this.getSession(sessionId);

      if (!session) {
        return res.status(404).json({
          success: false,
          status: 'expired',
          error: 'Нэвтрэх код хүчингүй болсон эсвэл хугацаа дууссан.'
        });
      }

      const sessionData = JSON.parse(session.session_data);

      if (sessionData.status === 'authenticated') {
        // This endpoint converts a session id into a logged-in session, which
        // makes that id a bearer credential — and it travels in a URL path,
        // so it lands in access logs, browser history and proxy logs. Left
        // reusable it stayed valid for ten minutes, and anyone who read it
        // out of any of those places could replay it for the account.
        //
        // So it is spent on first use. The exception is the browser that
        // already holds the resulting session: a duplicate in-flight poll or
        // a refresh must not lock the real user out of their own login.
        const alreadySignedIn = req.session.userId === sessionData.localUserId;
        if (sessionData.consumed && !alreadySignedIn) {
          return res.status(410).json({
            success: false,
            status: 'expired',
            error: 'Энэ нэвтрэх код аль хэдийн ашиглагдсан. Шинэ код авна уу.'
          });
        }

        const authorizedUniverseIds = await this.establishLogin(
          req, sessionId, sessionData, Number(session.expires_at)
        );

        return res.json({
          success: true,
          status: 'authenticated',
          userId: sessionData.robloxId,
          username: sessionData.username,
          authorizedUniverseIds,
          canCreatePass: Boolean(
            req.session.robloxAccessToken
            && req.session.robloxAccessTokenExpiresAt > Date.now()
            && authorizedUniverseIds.length
          )
        });
      }

      return res.json({
        success: true,
        status: sessionData.status,
        error: sessionData.error || undefined
      });
    } catch (error) {
      console.error('Auth status check error:', error);
      res.status(500).json({
        success: false,
        error: 'Аккаунтын төлөв шалгаж чадсангүй.'
      });
    }
  }

  async handleOAuthCallback(req, res) {
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const sessionId = state.split('.')[0];

    // Did this browser start this handshake with a same-tab redirect? Only
    // then may the callback sign it in; otherwise it is the phone that scanned
    // a QR for some other screen, and only that screen's poll may.
    const pending = req.session && req.session.oauthReturn;
    const sameBrowser = Boolean(sessionId && pending && pending.sessionId === sessionId);
    const returnTo = sameBrowser ? safeReturnPath(pending.next) : '/';
    // Never a page of our own: a "close this window" button cannot work in a
    // tab the site did not open, and inside Messenger there is no window to
    // close, so buyers got stuck there. Straight back to the site instead,
    // where ?login=failed opens the sign-in sheet with a "try again" note.
    const fail = () => res.redirect(303, withLoginFailed(returnTo));

    try {
      if (!sessionId || !state) {
        return fail();
      }

      const session = await this.getSession(sessionId);
      if (!session) {
        return fail();
      }

      const sessionData = JSON.parse(session.session_data);
      const expectedState = Buffer.from(sessionData.state || '');
      const receivedState = Buffer.from(state);
      const validState = expectedState.length === receivedState.length
        && crypto.timingSafeEqual(expectedState, receivedState);

      // Roblox sent the browser to a different host of ours than the one the
      // login started on, so this request carries none of the visitor's
      // cookies. Bounce it, code and state untouched, to the same path on the
      // starting host and finish there. `origin` was written by our own
      // server from the Host header Vercel routed — always one of this
      // project's domains — and `hop` stops any chance of a loop.
      const currentOrigin = typeof req.get === 'function' ? `${req.protocol}://${req.get('host')}` : null;
      if (validState && sessionData.status === 'pending' && sessionData.origin
          && currentOrigin && sessionData.origin !== currentOrigin && !req.query.hop
          && /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(sessionData.origin)) {
        const forward = new URLSearchParams();
        Object.entries(req.query).forEach(([key, value]) => {
          if (typeof value === 'string') forward.set(key, value);
        });
        forward.set('hop', '1');
        return res.redirect(303, `${sessionData.origin}/auth/roblox/callback?${forward}`);
      }

      // A reload of the callback URL after a same-tab sign-in already went
      // through: this browser holds the login it produced, so carry on to
      // the site rather than show a scary failure for something that worked.
      if (validState && sessionData.status === 'authenticated'
          && req.session && req.session.userId === sessionData.localUserId) {
        return res.redirect(303, DEFAULT_RETURN);
      }

      if (!validState || sessionData.status !== 'pending') {
        return fail();
      }

      if (req.query.error || !code) {
        sessionData.status = 'rejected';
        sessionData.error = 'Roblox зөвшөөрөл цуцлагдсан.';
        await this.saveSession(sessionId, null, sessionData, Number(session.expires_at));
        return fail();
      }

      sessionData.status = 'processing';
      await this.saveSession(sessionId, null, sessionData, Number(session.expires_at));

      const profile = await this.RobloxAuth.exchangeAuthorizationCode({
        code,
        codeVerifier: sessionData.codeVerifier,
        redirectUri: sessionData.redirectUri
      });

      let user = await this.getUserByRobloxId(profile.robloxId);
      if (!user) {
        user = await this.createUser(profile.username, profile.robloxId);
      }

      this.oauthGrants.set(sessionId, {
        accessToken: profile.accessToken,
        expiresAt: profile.accessTokenExpiresAt,
        refreshToken: profile.refreshToken,
        authorizedUniverseIds: profile.authorizedUniverseIds
      });

      const authenticated = {
        status: 'authenticated',
        localUserId: user.id,
        robloxId: profile.robloxId,
        username: profile.username,
        displayName: profile.displayName,
        picture: profile.picture
      };
      const handoffExpiresAt = Date.now() + 10 * 60 * 1000;
      await this.saveSession(sessionId, user.id, authenticated, handoffExpiresAt);

      if (sameBrowser) {
        // Same tab, same cookie: sign in right here and go back. This also
        // applies the Roblox grant on the instance that just received it,
        // which a poll landing on another serverless instance cannot.
        await this.establishLogin(req, sessionId, authenticated, handoffExpiresAt);
        return res.redirect(303, returnTo);
      }

      // A QR scanned with a phone, or a login that ended in another browser.
      // Rather than a dead-end "go back to the other screen" page, this
      // browser is signed in too — it just approved on Roblox as this very
      // account — and taken to the shop. The handoff is left unspent so the
      // screen that showed the QR still signs itself in on its next poll.
      if (req.session) {
        await this.establishLogin(req, sessionId, authenticated, handoffExpiresAt, { consume: false });
      }
      return res.redirect(303, DEFAULT_RETURN);
    } catch (error) {
      console.error('Roblox OAuth callback error:', error.response?.data || error.message);

      if (sessionId) {
        try {
          const session = await this.getSession(sessionId);
          if (session) {
            const sessionData = JSON.parse(session.session_data);
            sessionData.status = 'error';
            sessionData.error = 'Roblox баталгаажуулалт дууссангүй.';
            await this.saveSession(sessionId, null, sessionData, Number(session.expires_at));
          }
        } catch (sessionError) {
          console.error('OAuth session update error:', sessionError.message);
        }
      }

      return fail();
    }
  }

  // Logout
  async logout(req, res) {
    try {
      req.session.destroy((error) => {
        if (error) {
          console.error('Logout error:', error);
          return res.status(500).json({
            success: false,
            error: 'Logout failed'
          });
        }

        res.json({
          success: true,
          message: 'Logout successful'
        });
      });
    } catch (error) {
      console.error('Logout error:', error);
      res.status(500).json({ 
        success: false, 
        error: 'Logout failed' 
      });
    }
  }
}

module.exports = AuthController;

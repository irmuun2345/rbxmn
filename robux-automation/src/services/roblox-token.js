// A Roblox access token for this session that is valid right now.
//
// Roblox OAuth access tokens live 15 minutes. Every game-pass step — checking
// the experience is public, making it public, creating the pass — needs one,
// and buyers routinely take longer than that between signing in and ordering
// (they go off to Creator Dashboard to flip their game to Public). Before
// this, the check simply failed after 15 minutes and the buyer had to sign in
// again. The refresh token Roblox issues alongside lasts for months, so it is
// used here to get a new access token silently.
//
// Roblox rotates refresh tokens: the new one replaces the old in the session,
// which is saved before returning so a second request cannot reuse the spent
// one.

const REFRESH_MARGIN_MS = 60 * 1000;

const saveSession = (req) => new Promise((resolve, reject) => {
  if (typeof req.session.save !== 'function') return resolve();
  req.session.save((error) => (error ? reject(error) : resolve()));
});

/**
 * @returns {Promise<string|null>} a usable access token, or null when there is
 *          none and none can be obtained (the buyer must sign in again)
 */
async function freshAccessToken(req, RobloxAuth) {
  const session = req.session || {};
  const expiresAt = Number(session.robloxAccessTokenExpiresAt);
  if (session.robloxAccessToken && expiresAt > Date.now() + REFRESH_MARGIN_MS) {
    return session.robloxAccessToken;
  }
  // Within the last minute (or past it). Renew if we can; if we cannot, a
  // token that has not actually expired yet is still better than none.
  const stillValid = session.robloxAccessToken && expiresAt > Date.now()
    ? session.robloxAccessToken
    : null;
  if (!session.robloxRefreshToken || typeof RobloxAuth.refreshAccessToken !== 'function') {
    return stillValid;
  }

  try {
    const renewed = await RobloxAuth.refreshAccessToken(session.robloxRefreshToken);
    session.robloxAccessToken = renewed.accessToken;
    session.robloxAccessTokenExpiresAt = renewed.accessTokenExpiresAt;
    session.robloxRefreshToken = renewed.refreshToken;
    await saveSession(req);
    return renewed.accessToken;
  } catch (error) {
    // Revoked in Roblox settings, expired, or already rotated by a parallel
    // request. Dropped so the buyer is asked to sign in once, rather than
    // hitting the same failure on every click.
    console.error('Roblox token refresh failed:', error.response?.status || error.message);
    session.robloxRefreshToken = null;
    await saveSession(req).catch(() => {});
    return stillValid;
  }
}

module.exports = { freshAccessToken };

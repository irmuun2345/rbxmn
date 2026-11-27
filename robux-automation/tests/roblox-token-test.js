const assert = require('assert');
const { freshAccessToken } = require('../src/services/roblox-token');

// Roblox access tokens last 15 minutes; buyers take longer than that to set
// their game public. These pin down the silent renewal through the refresh
// token, and what happens when it cannot be renewed.

function sessionWith(fields) {
  return { saves: 0, ...fields, save(cb) { this.saves += 1; cb(null); } };
}

(async () => {
  // Still valid: used as is, Roblox not asked.
  let calls = 0;
  const RobloxAuth = {
    async refreshAccessToken(refreshToken) {
      calls += 1;
      if (refreshToken === 'revoked') throw Object.assign(new Error('invalid_grant'), { response: { status: 400 } });
      return { accessToken: `new-access-${calls}`, accessTokenExpiresAt: Date.now() + 900000, refreshToken: `rotated-${calls}` };
    }
  };
  const live = { session: sessionWith({ robloxAccessToken: 'live', robloxAccessTokenExpiresAt: Date.now() + 600000, robloxRefreshToken: 'r1' }) };
  assert.equal(await freshAccessToken(live, RobloxAuth), 'live');
  assert.equal(calls, 0);
  console.log('  ✓ a live access token is used without asking Roblox');

  // Expired: renewed, the rotated refresh token replaces the old one, saved.
  const expired = { session: sessionWith({ robloxAccessToken: 'old', robloxAccessTokenExpiresAt: Date.now() - 1000, robloxRefreshToken: 'r1' }) };
  assert.equal(await freshAccessToken(expired, RobloxAuth), 'new-access-1');
  assert.equal(expired.session.robloxAccessToken, 'new-access-1');
  assert.equal(expired.session.robloxRefreshToken, 'rotated-1', 'rotated refresh token is kept');
  assert.ok(expired.session.saves >= 1, 'session saved so the spent refresh token is not reused');
  console.log('  ✓ an expired access token is renewed silently and the refresh token rotated');

  // About to expire (inside the margin): renewed early rather than failing mid-request.
  const expiring = { session: sessionWith({ robloxAccessToken: 'soon', robloxAccessTokenExpiresAt: Date.now() + 10000, robloxRefreshToken: 'r2' }) };
  assert.equal(await freshAccessToken(expiring, RobloxAuth), 'new-access-2');
  console.log('  ✓ a token about to expire is renewed early');

  // Revoked in Roblox: null, and the dead refresh token dropped.
  const revoked = { session: sessionWith({ robloxAccessTokenExpiresAt: 0, robloxRefreshToken: 'revoked' }) };
  assert.equal(await freshAccessToken(revoked, RobloxAuth), null);
  assert.equal(revoked.session.robloxRefreshToken, null);
  console.log('  ✓ a revoked refresh token asks the buyer to sign in again, once');

  // Older sessions from before this change have no refresh token at all.
  const legacy = { session: sessionWith({ robloxAccessToken: 'old', robloxAccessTokenExpiresAt: 0 }) };
  assert.equal(await freshAccessToken(legacy, RobloxAuth), null);
  console.log('  ✓ a session with no refresh token reports none');

  console.log('Roblox token renewal tests passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

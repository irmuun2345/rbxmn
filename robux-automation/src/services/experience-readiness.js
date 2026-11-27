// Whether a buyer's experience can carry a Game Pass that we are able to buy.
//
// A pass can only be bought from its experience's Store tab when that
// experience is public AND age-rated 16+ (confirmed by hand, 2026-11-18).
// Both are required. The buyer sets them on Creator Dashboard and we verify
// here, from Roblox, every time.
//
// That verification is the gate, not the storefront's checklist. A pass created
// on a private or under-rated experience is a paid order nobody can deliver,
// so createGamePass refuses until this says ready — and refuses when it cannot
// tell (Roblox down, unexpected answer), because guessing "ready" costs money.

const DEFAULT_MIN_AGE = 16;

// Read per call, like the route flag in gamepass-route.js.
function requiredMinimumAge() {
  const configured = Number(process.env.GAMEPASS_MIN_AGE_RATING);
  return Number.isInteger(configured) && configured >= 0 ? configured : DEFAULT_MIN_AGE;
}

// Roblox reports the rating as an enum: AGE_RATING_ALL, AGE_RATING_9_PLUS,
// AGE_RATING_13_PLUS, AGE_RATING_17_PLUS, ... Parsed by shape rather than a
// fixed table so a new bracket (16+, 18+) is understood without a code change.
// Null means "not rated" — the questionnaire has not been submitted.
function parseAgeRating(value) {
  const text = String(value || '').toUpperCase();
  if (text === 'AGE_RATING_ALL') return 0;
  const match = text.match(/(\d+)_?PLUS/);
  return match ? Number(match[1]) : null;
}

// universe: the raw Open Cloud Universe resource.
// fallbackMinimumAge: the rating from the public game-page endpoint, used
// when the universe resource carries no readable ageRating.
function evaluateReadiness(universe, { fallbackMinimumAge = null } = {}) {
  const requiredAge = requiredMinimumAge();
  const isPublic = String(universe?.visibility || '').toUpperCase() === 'PUBLIC';
  const parsed = parseAgeRating(universe?.ageRating);
  const minimumAge = parsed !== null ? parsed : fallbackMinimumAge;
  const rated = minimumAge !== null;
  const ageOk = rated && minimumAge >= requiredAge;

  return {
    displayName: universe?.displayName || null,
    isPublic,
    rated,
    minimumAge,
    requiredAge,
    ageOk,
    missing: [!isPublic && 'public', !ageOk && 'age'].filter(Boolean),
    ready: isPublic && ageOk
  };
}

// The buyer-facing sentence for a not-ready experience. Names the steps, never
// the delivery route.
function readinessMessage(readiness) {
  if (readiness.ready) return null;
  const steps = [];
  if (readiness.missing.includes('public')) steps.push('Manage Audience дээр Public болгох');
  if (readiness.missing.includes('age')) {
    steps.push(`насны үнэлгээг (Maturity & Compliance асуулга) ${readiness.requiredAge}+ болгох`);
  }
  return `Захиалга үүсгэхийн өмнө Creator Dashboard дээр тоглоомоо ${steps.join(', мөн ')} хэрэгтэй.`;
}

module.exports = {
  requiredMinimumAge,
  parseAgeRating,
  evaluateReadiness,
  readinessMessage
};

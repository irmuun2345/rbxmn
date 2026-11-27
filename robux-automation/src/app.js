const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const bodyParser = require('body-parser');
const dotenv = require('dotenv');
const path = require('path');

// Load environment variables
dotenv.config({ path: path.join(__dirname, '../config/.env') });

// Import middleware
const { requireAdminAuth, adminLogin, adminRegister } = require('./middleware/admin-auth');
const { cspNonce, securityHeaders, permissionsPolicy, nonceStampedHtml } = require('./middleware/security-headers');
const { PostgresSessionStore } = require('./middleware/session-store');
const { blockKnownScrapers, globalLimiter } = require('./middleware/anti-scraping');

// Import services
const RobloxAuth = require('./services/roblox-auth');
const receiptStorage = require('./services/receipt-storage');

// Import models
const { dbHelpers } = require('./models/db');

const app = express();
// Get the port set by the server or default to 3003
const PORT = app.get('port') || process.env.PORT || 3003;

const isProduction = process.env.NODE_ENV === 'production';
const PUBLIC_DIR = path.join(__dirname, '../public');
// How long a login lasts without being used. Rolling (see below), so anyone
// who visits at least once in this window stays signed in indefinitely.
// Customers sign in through Roblox on a phone; making them do it again every
// day was the main complaint, so they get 30 days. Admin logins are cut to 7
// days at login time (controllers/admin/auth.js) — still rolling, so an admin
// who works daily never sees the login page, but a forgotten laptop session
// that can approve payouts does not live for a month.
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

// A hardcoded fallback secret is the same as no secret at all: it's in the
// source, so anyone who can read this file can forge an admin session cookie.
// In production the process refuses to start without a real one.
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET || SESSION_SECRET === 'replace-with-a-long-random-value') {
  if (isProduction) {
    console.error(
      'FATAL: SESSION_SECRET is not set. Generate one with:\n' +
      "  node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\""
    );
    process.exit(1);
  }
  console.warn('WARNING: SESSION_SECRET is unset — using a random per-restart secret (development only).');
}

// Encrypts the bot's Roblox cookie and authenticator seed in the database.
// Same rule as above: without it, a copied robux.db hands someone the bot
// account outright, so production refuses to boot rather than store them in
// the clear.
require('./services/credentials').assertCredentialKey();

// ---------------------------------------------------------------------------
// Proxy awareness
// ---------------------------------------------------------------------------

// Rate limiting and the audit log both key on req.ip. Behind a proxy without
// this, every request reports the proxy's address: the audit trail records
// one IP for everyone, and the first person to trip a limit locks out the
// whole site. Left off in development, where trusting XFF would let anyone
// spoof their own address.
if (isProduction) {
  app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1));
}

// Version disclosure — free reconnaissance for anyone fingerprinting the stack.
app.disable('x-powered-by');

// ---------------------------------------------------------------------------
// Security middleware — first, so it covers every route including static
// ---------------------------------------------------------------------------

app.use(cspNonce);
app.use(securityHeaders);
app.use(permissionsPolicy);
app.use(blockKnownScrapers);
app.use(globalLimiter);

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

// Explicit ceilings. Every JSON endpoint here takes a handful of fields, so
// anything larger is either a mistake or an attempt to tie up memory.
//
// The Bonum webhook is signed over its exact bytes, and re-serialising the
// parsed object is not guaranteed to reproduce them — so for that one path
// the raw buffer is kept alongside the parsed body.
const keepRawBodyForWebhook = (req, res, buffer) => {
  if (req.originalUrl.split('?')[0] === '/payments/bonum/webhook') req.rawBody = Buffer.from(buffer);
};
app.use(bodyParser.json({ limit: '64kb', verify: keepRawBodyForWebhook }));
app.use(bodyParser.urlencoded({ extended: true, limit: '64kb', verify: keepRawBodyForWebhook }));
app.use(cookieParser());

// Session configuration with secure settings
app.use(session({
  name: 'rbx.sid',
  secret: SESSION_SECRET || require('crypto').randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  // Persistent store: the default MemoryStore leaks expired sessions and
  // drops everyone's login on restart.
  store: new PostgresSessionStore({ ttlMs: SESSION_TTL_MS }),
  // Slides the expiry on activity: every request pushes it back out to the
  // full window, so only someone who stays away that long has to sign in.
  rolling: true,
  cookie: {
    secure: isProduction, // Only use secure cookies in production
    httpOnly: true, // Prevent client-side access to cookies
    // Blocks the cookie from riding along on cross-site requests, which is
    // what makes CSRF against the admin endpoints impractical.
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS
  }
}));

// ---------------------------------------------------------------------------
// Static assets
// ---------------------------------------------------------------------------

// The site used to ship its icon as /favicon.svg. Browsers cache a favicon
// hard and by URL, and anything that saw the old site — or any client that
// guesses /favicon.ico without reading the markup — keeps asking for those
// two paths forever. Point both at the current mark so a stale request can
// never resurrect the old art. Ahead of express.static on purpose: it wins
// even if an old favicon.svg is still sitting in a deployment bundle.
app.get(['/favicon.ico', '/favicon.svg'], (req, res) => {
  res.redirect(301, '/img/favicon.png');
});

// The front door shipped at /main for a few days before it became the site
// root. Anything that saw it in that window — a bookmark, a shared link, a
// search result — should land on the page rather than on a 404, and 301 is
// what tells a crawler the move is permanent. Ahead of the HTML handler,
// which would otherwise look for a main.html that no longer exists.
app.get(['/main', '/main.html'], (req, res) => {
  res.redirect(301, '/');
});

// HTML goes through the nonce stamper; everything else through static.
// index:false stops static from serving index.html behind the stamper's back.
app.use(nonceStampedHtml(PUBLIC_DIR));
app.use(express.static(PUBLIC_DIR, {
  index: false,
  dotfiles: 'ignore',
  // Fingerprint-free filenames, so revalidate rather than cache hard.
  maxAge: isProduction ? '1h' : 0
}));

// Crawlers are told to stay out of everything but the storefront itself.
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send([
    'User-agent: *',
    'Disallow: /admin',
    'Disallow: /admin.html',
    'Disallow: /admin-login.html',
    'Disallow: /auth/',
    'Disallow: /profile',
    'Disallow: /pricing',
    'Disallow: /packages',
    'Disallow: /events',
    'Disallow: /bank-account',
    'Disallow: /group-info',
    '',
    'User-agent: GPTBot',
    'Disallow: /',
    '',
    'User-agent: CCBot',
    'Disallow: /',
    '',
    'User-agent: ClaudeBot',
    'Disallow: /',
    '',
    'User-agent: Bytespider',
    'Disallow: /',
    ''
  ].join('\n'));
});

// Import routes
require('./routes')(app, {
  dbHelpers,
  RobloxAuth,
  requireAdminAuth,
  adminLogin,
  adminRegister
});

// Health check endpoint.
//
// receiptStorage reports which backend uploads would use: 'blob' when the Blob
// token is present, 'local' on a developer machine, and 'unconfigured' when a
// deployment is missing BLOB_READ_WRITE_TOKEN — which is checkable right after
// a deploy, instead of surfacing as a failed upload from a buyer who has
// already transferred the money. It names no secret.
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    receiptStorage: receiptStorage.backendName,
    timestamp: new Date().toISOString()
  });
});

// ---------------------------------------------------------------------------
// Fallbacks
// ---------------------------------------------------------------------------

// Without these, an unmatched route returns express's HTML "Cannot GET /x"
// and a thrown error returns a stack trace — both of which tell an attacker
// about the stack, and neither of which the front end can parse.
app.use((req, res) => {
  res.status(404).json({ success: false, error: 'Хүсэлт олдсонгүй.' });
});

app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  if (res.headersSent) return next(error);
  res.status(error.status || 500).json({
    success: false,
    error: 'Серверийн алдаа гарлаа.',
    // The real message only ever reaches a developer's own console.
    ...(isProduction ? {} : { detail: error.message })
  });
});

// Start server
// Note: The server is actually started in server.js, this is just for consistency
console.log(`Robux Automation Server configured for port ${PORT}`);

module.exports = app;

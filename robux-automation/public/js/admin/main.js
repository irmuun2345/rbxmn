// Admin dashboard entry point.
//
// Loaded as `<script type="module">`, so it runs once the document has been
// parsed. Every panel wires its own listeners through an `initX()`; the data
// only loads after /admin/profile confirms there is a live admin session.
//
// The redirect below is a convenience, not a control. Nothing on this page is
// protected by hiding it: every /admin route is behind requireAdminAuth
// server-side, and a visitor who skips the redirect still gets 401s.

import { initNav } from './nav.js';
import { initAccount, loadAdminProfile } from './account.js';
import { initBankAccounts, loadBankAccount } from './banking.js';
import { initOrders, loadOrders, loadAutomationStatus } from './orders.js';
import { initSales, loadSalesStats, loadSalesList } from './stats.js';
import { initStalled, loadStalledOrders } from './stalled.js';
import { initGroup, loadGroupSettings, loadBotStatus, loadMemberships } from './group.js';
import { initCatalog, loadLevels, loadEvents, loadPackages, loadRobuxSendLimits } from './catalog.js';
import { initSupport, loadPhoneLinks, loadGiftCards } from './support.js';
import { initReferrals, loadReferralSettings, loadReferralCodes } from './referrals.js';
import { initAudit, loadAuditLog } from './audit.js';
import { initAdmins, loadAdmins } from './admins.js';

initNav();
initAccount();
initAdmins();
initBankAccounts();
initOrders();
initSales();
initStalled();
initGroup();
initCatalog();
initSupport();
initReferrals();
initAudit();

// Everything the dashboard shows, fetched in parallel. Each loader reports
// its own failure into its own panel, so one dead endpoint does not blank the
// page — only a failed profile check does, and that means "not signed in".
async function boot() {
  let profile;
  try {
    profile = await loadAdminProfile();
  } catch {
    window.location.replace('/admin-login.html');
    return;
  }

  await Promise.all([
    profile.role === 'owner' ? loadAdmins() : null,
    loadBankAccount(),
    loadOrders(), loadSalesStats().then(loadSalesList), loadAutomationStatus(), loadStalledOrders(),
    loadGroupSettings(), loadBotStatus(), loadMemberships(),
    loadLevels(), loadEvents(), loadPackages(), loadRobuxSendLimits(),
    loadPhoneLinks(), loadGiftCards(),
    loadReferralSettings(), loadReferralCodes(),
    loadAuditLog()
  ]);
}

boot();

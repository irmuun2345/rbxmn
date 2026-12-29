// While a new version goes live, a page can arrive a few seconds before the
// built files it names, or name files that have just been removed. Its islands
// then never start, and on the homepage that is the whole checkout.
//
// This runs in the browser, inline and ahead of those files, so it cannot be
// missing itself. When one of them fails it waits, makes sure the site answers
// (a reload without a connection would lose the page too), and reloads. Three
// times at most, counted per tab, and the count clears once a page loads whole.
function reloadAfterUpdate() {
  const KEY = 'rbx-reloads';
  const WAITS = [1500, 4000, 8000];
  let failed = false;

  window.addEventListener('error', (event) => {
    const url = event.target && (event.target.src || event.target.href);
    if (failed || typeof url !== 'string' || !url.startsWith(location.origin + '/dist/')) return;
    failed = true;
    try {
      const tries = Number(sessionStorage.getItem(KEY)) || 0;
      if (tries >= WAITS.length) return;
      setTimeout(() => {
        fetch(url, { cache: 'no-store' }).then(() => {
          sessionStorage.setItem(KEY, String(tries + 1));
          location.reload();
        }).catch(() => {});
      }, WAITS[tries]);
    } catch {
      // No storage means nothing to count with, and an uncounted reload could loop.
    }
  }, true);

  window.addEventListener('load', () => {
    try {
      if (!failed) sessionStorage.removeItem(KEY);
    } catch { /* nothing was counted */ }
  });
}

module.exports = { RELOAD_SCRIPT: `<script>(${reloadAfterUpdate})()</script>` };

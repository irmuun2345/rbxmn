// The built scripts must reach the browser as ES modules, under their hashed
// names. Run without a build this checks the mapping against a fixture.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { builtAssets } = require('../src/middleware/built-assets');
const { createCatalogCache } = require('../src/services/catalog-cache');

async function run() {
  // Vercel's builder turns traced ES-module .js files into CommonJS, which
  // took the checkout down once. Only .mjs output is safe.
  const config = fs.readFileSync(path.join(__dirname, '../vite.config.mjs'), 'utf8');
  assert.match(config, /entryFileNames: '[^']+\.mjs'/, 'entry scripts must be emitted as .mjs');
  assert.match(config, /chunkFileNames: '[^']+\.mjs'/, 'chunks must be emitted as .mjs');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'built-assets-'));
  const html = '<link rel="stylesheet" href="/dist/home.css"><script type="module" src="/dist/home.js"></script>';
  try {
    assert.equal(builtAssets(root).rewrite(html), html, 'no build leaves the page untouched');

    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist/manifest.json'), JSON.stringify({
      'web/home.ts': { file: 'home-abc.mjs', name: 'home', isEntry: true, css: ['home-def.css'], imports: ['_a'] },
      _a: { file: 'chunks/a-1.mjs', name: 'a', imports: ['_b'] },
      _b: { file: 'chunks/b-2.mjs', name: 'b' }
    }));
    const page = builtAssets(root).rewrite(html);
    assert.ok(page.includes('href="/dist/home-def.css"'));
    assert.ok(page.includes('src="/dist/home-abc.mjs"'));
    assert.ok(page.includes('rel="modulepreload" href="/dist/chunks/b-2.mjs"'), 'nested imports are preloaded');
    // The guard has to be listening before anything it watches can fail.
    assert.equal(page.split('rbx-reloads').length, 2, 'one reload guard');
    assert.ok(page.indexOf('rbx-reloads') < page.indexOf('/dist/home-def.css'));
    assert.ok(!page.includes('home.js') && !page.includes('home.css'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // Vercel serves files in public/ before calling the app, so /admin.html would
  // arrive raw: no real stylesheet names, no security headers. Every page must
  // be redirected to the address the app answers.
  const publicDir = path.join(__dirname, '../public');
  const { redirects } = JSON.parse(fs.readFileSync(path.join(__dirname, '../vercel.json'), 'utf8'));
  const target = (url) => {
    const rule = redirects.find(({ source }) => new RegExp(`^${source.replace(/:\w+(?=\()/g, '')}$`).test(url));
    return rule?.destination.replace(':page', url.slice(1, -'.html'.length));
  };
  assert.equal(target('/index.html'), '/');
  fs.readdirSync(publicDir).filter((file) => file.endsWith('.html') && file !== 'index.html').forEach((file) => {
    assert.equal(target(`/${file}`), `/${file.slice(0, -'.html'.length)}`, `${file} must be redirected`);
  });
  assert.equal(target('/js/admin/main.js'), undefined);

  const cache = createCatalogCache(1000);
  let reads = 0;
  const load = (done) => done(null, (reads += 1));
  assert.equal(await cache.read('k', load), 1);
  assert.equal(await cache.read('k', load), 1, 'a repeat read is served from memory');
  cache.clear();
  assert.equal(await cache.read('k', load), 2, 'an admin edit shows immediately');
  await assert.rejects(cache.read('bad', (done) => done(new Error('down'))));
  assert.equal(await cache.read('bad', load), 3, 'a failed read is not remembered');

  console.log('Built assets test passed.');
}

run().catch((error) => { console.error(error); process.exit(1); });

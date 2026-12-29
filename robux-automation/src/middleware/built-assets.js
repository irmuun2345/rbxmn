const fs = require('fs');
const path = require('path');
const { RELOAD_SCRIPT } = require('./reload-after-update');

// Maps the logical names the HTML uses (/dist/home.js, /dist/home.css) to the
// hashed files Vite actually built. Hashed names are what make it safe to
// cache them for a year: a new build is a new URL, so a browser can never pair
// an old entry script with chunks that no longer exist.
//
// The manifest is read again whenever it changes, so `npm run dev:web` works
// without restarting the server. No manifest (nothing built yet) leaves the
// HTML untouched.
function builtAssets(publicDir) {
  const manifestPath = path.join(path.resolve(publicDir), 'dist', 'manifest.json');
  let mtimeMs = null;
  let entries = new Map();

  function refresh() {
    let stats;
    try {
      stats = fs.statSync(manifestPath);
    } catch {
      mtimeMs = null;
      entries = new Map();
      return;
    }
    if (stats.mtimeMs === mtimeMs) return;

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const next = new Map();
    Object.values(manifest).filter((item) => item.isEntry).forEach((item) => {
      // Everything the entry imports statically, however deep. Without a hint
      // the browser only discovers these after downloading the entry itself.
      const imports = new Set();
      const css = new Set();
      const visit = (chunk) => {
        (chunk.imports || []).forEach((key) => {
          const child = manifest[key];
          if (!child || child === item || imports.has(child.file)) return;
          imports.add(child.file);
          visit(child);
        });
        (chunk.css || []).forEach((file) => css.add(file));
      };
      visit(item);
      next.set(item.name, { file: item.file, css: [...css], imports: [...imports] });
    });
    entries = next;
    mtimeMs = stats.mtimeMs;
  }

  return {
    // Identifies the current build, for callers that cache rewritten HTML.
    version() {
      refresh();
      return mtimeMs;
    },

    rewrite(html) {
      refresh();
      let guarded = false;
      return html
        .replace(/<link rel="stylesheet" href="\/dist\/([\w-]+)\.css">/g, (tag, name) => {
          const entry = entries.get(name);
          if (!entry || !entry.css.length) return tag;
          // Once, ahead of the first built file it watches.
          const guard = guarded ? [] : [RELOAD_SCRIPT];
          guarded = true;
          return guard
            .concat(entry.css.map((file) => `<link rel="stylesheet" href="/dist/${file}">`))
            .concat([entry.file, ...entry.imports]
              .map((file) => `<link rel="modulepreload" href="/dist/${file}">`))
            .join('\n  ');
        })
        .replace(/src="\/dist\/([\w-]+)\.js"/g, (attribute, name) => {
          const entry = entries.get(name);
          return entry ? `src="/dist/${entry.file}"` : attribute;
        });
    }
  };
}

module.exports = { builtAssets };

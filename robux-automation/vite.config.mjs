// Builds the Svelte islands in web/ into public/dist/.
//
// The pages stay plain HTML served by Express; each one that wants islands
// links /dist/<page>.css and loads /dist/<page>.js as a module. Entry and CSS
// names are fixed so the HTML never has to change between builds; shared
// chunks and fonts carry a hash.
import { defineConfig } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [tailwindcss(), svelte({ preprocess: vitePreprocess() })],
  // Served by Express from public/, so built files live under /dist/.
  base: '/dist/',
  publicDir: false,
  build: {
    outDir: here('./public/dist'),
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: true,
    rollupOptions: {
      input: { home: here('./web/home.ts'), site: here('./web/site.ts'), app: here('./web/app.ts') },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: (asset) =>
          asset.names?.some((name) => name.endsWith('.css')) ? '[name][extname]' : 'assets/[name]-[hash][extname]'
      }
    }
  }
});

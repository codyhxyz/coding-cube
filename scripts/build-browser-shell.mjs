import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// just-bash's browser entry still externalizes npm dependencies. Bundle them
// once, on our host, rather than making visitors depend on an ESM CDN.
await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['public/app/shell-worker.js'],
  outfile: 'node_modules/.cache/coding-cube/shell-worker.mjs',
  bundle: true,
  platform: 'browser',
  format: 'esm',
  minify: true,
  plugins: [{
    name: 'browser-zlib',
    setup(plugin) {
      // The upstream browser entry documents gzip support as unavailable.
      plugin.onResolve({ filter: /^node:zlib$/ }, () => ({ path: 'zlib', namespace: 'browser' }));
      plugin.onLoad({ filter: /.*/, namespace: 'browser' }, () => ({
        contents: `export const constants = {};
export function gunzipSync() { throw new Error("gzip is not available in this browser shell; use uncompressed tar files."); }
export const gzipSync = gunzipSync;`,
      }));
    },
  }],
});

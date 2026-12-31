import { createHash } from 'node:crypto';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { VENDOR_ASSETS } from '../src/vendor-assets.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const publicDir = path.join(root, 'public');
const modules = path.join(root, 'node_modules');
const dist = path.join(here, 'dist');
// The address in a `new Worker('/app/…')` call.
const WORKER = /(new Worker\(\s*['"])(\/app\/[^'"?]+)/g;
const vendor = new Map(VENDOR_ASSETS.map(([route, source]) => [route, path.join(modules, source)]));

// public/ is what `npm start` serves, as written: one request per module, which costs
// nothing on loopback. Over a real network it was a waterfall of twenty, so the hosted page
// gets the same source as one file. Entry points come from the HTML and from the
// `new Worker('/app/…')` calls, so a module added to public/ needs nothing added here.
await rm(dist, { recursive: true, force: true });
await cp(publicDir, dist, {
  recursive: true,
  filter: (source) => source !== path.join(publicDir, 'app') && source !== path.join(publicDir, 'styles.css'),
});

const workers = new Map(); // worker address -> the same address with its content's hash
await buildWorkers();
await buildPage();

// Pages joins the values when two rules match, and `no-cache` would win; `!` drops it first.
await writeFile(path.join(dist, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(self)
  Cache-Control: no-cache

/icons/*
  ! Cache-Control
  Cache-Control: public, max-age=86400

/fonts/*
  ! Cache-Control
  Cache-Control: public, max-age=604800

/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable

/vendor/hunch/*
  ! Cache-Control
  Cache-Control: public, max-age=604800, immutable
`);

console.log(`Built ${dist}`);

function bundle(options) {
  return build({ bundle: true, minify: true, format: 'esm', target: 'es2022', logLevel: 'warning', plugins: [routes()], ...options });
}

// The source imports by the URL the gateway serves (`/vendor/xterm.mjs`), not by path.
function routes() {
  return {
    name: 'routes',
    setup({ onResolve, onLoad }) {
      onResolve({ filter: /^\// }, ({ path: route, kind }) => {
        // An entry point is a file path. A font or image keeps its own URL, and so does
        // hunch: 63 KB that only somebody turning on air swipe ever needs.
        if (kind === 'entry-point') return null;
        if (kind === 'url-token' || route.startsWith('/vendor/hunch/')) return { path: route, external: true };
        return { path: vendor.get(route) ?? path.join(publicDir, route) };
      });
      onLoad({ filter: /\/public\/app\/[^/]+\.js$/ }, async ({ path: file }) => ({
        contents: (await readFile(file, 'utf8')).replace(WORKER, (call, open, route) => `${open}${workers.get(route) ?? route}`),
        loader: 'js',
      }));
    },
  };
}

// A worker keeps its own address, because an open tab can start one long after a deploy has
// replaced every hashed file. The query is its content, so a cache cannot pair a new page
// with an old worker.
async function buildWorkers() {
  const appDir = path.join(publicDir, 'app');
  for (const name of (await readdir(appDir)).filter((each) => each.endsWith('.js'))) {
    for (const [, , route] of (await readFile(path.join(appDir, name), 'utf8')).matchAll(WORKER)) workers.set(route, null);
  }
  for (const route of workers.keys()) {
    await bundle({ entryPoints: [path.join(publicDir, route)], outfile: path.join(dist, route), sourcemap: true });
    workers.set(route, `${route}?v=${hash(await readFile(path.join(dist, route)))}`);
  }
}

async function buildPage() {
  let html = await readFile(path.join(publicDir, 'index.html'), 'utf8');

  // Inlined, so the first paint waits for the document and nothing else.
  const sheets = [...html.matchAll(/[ \t]*<link rel="stylesheet" href="(\/[^"]+)"[^>]*>\n/g)];
  if (!sheets.length) throw new Error('index.html links no stylesheet');
  const css = await bundle({
    stdin: { contents: sheets.map(([, href]) => `@import "${href}";`).join('\n'), loader: 'css', resolveDir: publicDir },
    write: false,
  });
  sheets.forEach(([tag], index) => {
    html = html.replace(tag, () => (index ? '' : `    <style>${css.outputFiles[0].text.trim()}</style>\n`));
  });

  const scripts = [...html.matchAll(/<script type="module" src="(\/app\/[^"]+)">/g)];
  if (!scripts.length) throw new Error('index.html loads no module from /app/');
  for (const [tag, src] of scripts) {
    const { metafile } = await bundle({
      entryPoints: [path.join(publicDir, src)],
      outdir: path.join(dist, 'assets'),
      entryNames: '[name]-[hash]',
      sourcemap: true,
      metafile: true,
    });
    const file = Object.keys(metafile.outputs).find((each) => each.endsWith('.js'));
    html = html.replace(tag, () => `<script type="module" src="/assets/${path.basename(file)}">`);
  }

  // The deploy job reads this back off the live page. The document names every file by its
  // content and carries the styles, so its hash is the build's.
  const stamp = hash(html);
  html = html.replace('</title>', () => `</title>\n    <meta name="build" content="v=${stamp}" />`);
  await writeFile(path.join(dist, 'index.html'), html);
  // Without a 404.html, Pages answers a missing file with the page and a 200, and under
  // /assets/ a browser would keep that HTML as the script for a year. A stray URL still
  // gets the working cube, now with an honest status.
  await writeFile(path.join(dist, '404.html'), html);
  console.log(`Stamped build ${stamp}`);
}

function hash(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 12);
}

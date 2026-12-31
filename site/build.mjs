import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { DEFAULT_WEB_ORIGIN } from '../public/app/connection-config.js';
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
// `new Worker('/app/…')` calls, so a module added to public/ needs nothing added here. One
// written any other way would be missing from dist, so assertComplete() stops the build.
await rm(dist, { recursive: true, force: true });
await cp(publicDir, dist, {
  recursive: true,
  filter: (source) => source !== path.join(publicDir, 'app') && source !== path.join(publicDir, 'styles.css'),
});

const workers = new Map(); // worker address -> the same address with its content's hash
await buildWorkers();
const page = await buildPage();
await assertComplete(page);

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
  Cache-Control: public, max-age=31536000, immutable

/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable

/vendor/hunch/*
  ! Cache-Control
  Cache-Control: public, max-age=604800, immutable
`);

// The deploy job reads the stamp back off the live page, so it covers every file shipped:
// a deploy that changed only install.sh has to be told apart from one that never landed.
const shipped = createHash('sha256').update(page);
for (const file of await files(dist)) shipped.update(`\0${file}\0`).update(await readFile(path.join(dist, file)));
const stamp = shipped.digest('hex').slice(0, 12);
const stamped = page.replace('</title>', () => `</title>\n    <meta name="build" content="v=${stamp}" />`);
await writeFile(path.join(dist, 'index.html'), stamped);
// Without a 404.html, Pages answers a missing file with the page and a 200, and under
// /assets/ a browser would keep that HTML as the script for a year. A stray URL still
// gets the working cube, now with an honest status.
await writeFile(path.join(dist, '404.html'), stamped);
console.log(`Stamped build ${stamp}`);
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
      onLoad({ filter: /\/public\/app\/.+\.js$/ }, async ({ path: file }) => ({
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
  for (const name of (await files(appDir)).filter((each) => each.endsWith('.js'))) {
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

  // A font keeps its name, so its content goes in the query: a changed font is a new URL.
  html = html.replace(/\/fonts\/[^"'()?#\s]+/g, (route) => `${route}?v=${hash(readFileSync(path.join(publicDir, route)))}`);
  // The copied original goes; what ships is written at the end, once it can carry a stamp.
  await rm(path.join(dist, 'index.html'));
  return html;
}

// Checked on what the build wrote, not on the source: comments are gone, and whatever the
// patterns above failed to recognise is still sitting there as it was typed.
async function assertComplete(html) {
  const problems = [];
  for (const [tag, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    const src = attributes.match(/\bsrc\s*=\s*["']?([^"'\s>]+)/)?.[1];
    const data = /\btype\s*=\s*["']?application\//.test(attributes); // JSON-LD
    const imports = !data && /\bimport\s*(["'({*]|[\w$]+\s*(,|from\b))/.test(body);
    if (src ? !/^(\/assets\/|https:)/.test(src) : imports) problems.push(`index.html: script not bundled: ${tag.slice(0, 120)}`);
  }
  for (const [tag] of html.matchAll(/<link\b[^>]*\bstylesheet\b[^>]*>/g)) {
    if (!/\bhref\s*=\s*["']?https:/.test(tag)) problems.push(`index.html: stylesheet not inlined: ${tag}`);
  }

  // Every file the page and the manifest name: by href or src, or by full address, which is
  // how link previews and the install command are written.
  const manifest = await readFile(path.join(dist, 'manifest.webmanifest'), 'utf8');
  const named = [
    ...[...html.matchAll(/\s(?:href|src)\s*=\s*["']?([^"'\s>]+)/g)].map(([, url]) => ['index.html', url]),
    ...[...html.matchAll(new RegExp(`${DEFAULT_WEB_ORIGIN}/[^"'\\s<|]*`, 'g'))].map(([url]) => ['index.html', url]),
    ...[...manifest.matchAll(/"src"\s*:\s*"([^"]+)"/g)].map(([, url]) => ['manifest.webmanifest', url]),
  ];
  for (const [name, address] of named) {
    const url = new URL(address, DEFAULT_WEB_ORIGIN);
    if (url.origin === DEFAULT_WEB_ORIGIN && url.pathname !== '/' && !(await isShipped(url.pathname))) problems.push(`${name}: ${address} is not in the build`);
  }

  const scripts = (await files(dist)).filter((each) => /^(assets|app)\/.*\.js$/.test(each));
  const sources = await Promise.all(scripts.map(async (each) => [each, await readFile(path.join(dist, each), 'utf8')]));
  for (const [name, text] of sources) {
    // `new Worker("/app/x.js?v=…")` is the one form that gets built.
    for (const [call] of text.matchAll(/\bnew (?:Shared)?Worker\((?!"\/app\/[^"?]+\?v=)[^)]{0,80}|\bimport\.meta\.url\b|\bserviceWorker\.register\([^)]{0,80}|\.addModule\([^)]{0,80}/g)) {
      problems.push(`${name}: not built: ${call} (the build only follows new Worker('/app/<file>.js', …))`);
    }
  }
  for (const [name, text] of [['index.html', html], ...sources]) {
    for (const [, route, query] of text.matchAll(/["'`(](\/(?:app|assets|fonts|icons|vendor)\/[^"'`)?#\s]*)(\?v=)?/g)) {
      const computed = /\/$|\$\{/.test(route); // '/icons/' + name
      if (!computed && !(await isShipped(route))) problems.push(`${name}: ${route} is not in the build`);
      else if (/^\/(app|fonts)\//.test(route) && !query) problems.push(`${name}: ${route} has no content hash`);
    }
  }
  if (problems.length) throw new Error(`the build is incomplete:\n  ${[...new Set(problems)].join('\n  ')}`);
}

// Pages also serves privacy.html at /privacy and docs/index.html at /docs/.
async function isShipped(route) {
  const found = await Promise.all([route, `${route}.html`, `${route}/index.html`].map((each) => stat(path.join(dist, each)).catch(() => null)));
  return found.some((each) => each?.isFile());
}

async function files(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((each) => each.isFile()).map((each) => path.relative(directory, path.join(each.parentPath, each.name))).sort();
}

function hash(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 12);
}

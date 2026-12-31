// Opens the built page in headless Chrome, as a stranger at the hosted address gets it, and
// fails unless the demo comes up. The page behaves differently anywhere but its own origin,
// so Chrome is told that origin is this server. Every other name resolves to nothing, which
// is also why this can never reach the real site. Chrome and openssl are on the CI image
// and on any Mac this is worked on, so nothing is installed.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_WEB_ORIGIN } from '../public/app/connection-config.js';
import { MIN_FACE_COUNT } from '../public/app/face-count.js';

const run = promisify(execFile);
const TIMEOUT = 60_000;
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const chrome = process.env.CHROME
  || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

// Ctrl-C reaches Chrome too, and half way through its own shutdown it can hang, so it is
// killed outright. Passing execFile the signal would only send it a SIGTERM.
const interrupted = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => interrupted.abort());

const temp = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-boot-'));
const missing = new Set();
let server;
try {
  const [key, cert] = [path.join(temp, 'key.pem'), path.join(temp, 'cert.pem')];
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert]);
  server = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, async (req, res) => {
    const { pathname } = new URL(req.url, DEFAULT_WEB_ORIGIN);
    // Pages serves privacy.html at /privacy and docs/index.html at /docs/.
    const file = [pathname, `${pathname}.html`, `${pathname}/index.html`].map((each) => path.join(dist, each))
      .find((each) => statSync(each, { throwIfNoEntry: false })?.isFile());
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      // /session is a Pages Function, not a file; the page may ask whether it is there.
      if (pathname !== '/session') missing.add(pathname);
      res.writeHead(404).end();
    }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  interrupted.signal.throwIfAborted();

  // One canvas shows the terminals, so a page with no 3D is the one that has six to count.
  const flat = await visit('flat', '--disable-3d-apis');
  const painted = await visit('painted', '--enable-unsafe-swiftshader');
  const terminals = flat.dom.match(/class="xterm-helper-textarea"/g)?.length ?? 0;
  const problems = [
    ...(flat.killed || terminals === MIN_FACE_COUNT ? [] : [`${terminals} of ${MIN_FACE_COUNT} terminals without 3D`]),
    ...(painted.killed || /<section class="rig[^"]*\bis-painted\b/.test(painted.dom) ? [] : ['the canvas did not take the terminals over']),
    ...[flat, painted].flatMap(({ killed, dom, stderr }) => [
      ...(killed ? [`timed out after ${TIMEOUT / 1000} s: the page never went idle`]
        : /<body[^>]*\bis-demo\b/.test(dom) ? [] : ['not in the demo a first visit gets (no is-demo on <body>)']),
      ...stderr.split('\n').filter((line) => /CONSOLE.*Uncaught/.test(line)),
    ]),
    ...[...missing].map((route) => `missing from the build: ${route}`),
  ];
  if (problems.length) throw new Error(`the built page did not come up:\n  ${problems.join('\n  ')}`);
  console.log(`Built page boots: ${terminals} terminals in the demo, or a canvas of them, nothing missing, no uncaught errors`);
} catch (error) {
  if (!interrupted.signal.aborted) throw error;
  console.error('boot check interrupted');
  process.exitCode = 130;
} finally {
  server?.close();
  server?.closeAllConnections();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

async function visit(profile, flag) {
  const opening = run(chrome, [
    flag,
    '--headless',
    '--dump-dom',
    '--virtual-time-budget=2000',
    '--enable-logging=stderr',
    '--no-first-run',
    '--no-proxy-server',
    '--ignore-certificate-errors',
    `--host-resolver-rules=MAP ${new URL(DEFAULT_WEB_ORIGIN).hostname}:443 127.0.0.1:${server.address().port}, MAP * ~NOTFOUND`,
    `--user-data-dir=${path.join(temp, profile)}`,
    `${DEFAULT_WEB_ORIGIN}/`,
  ], { timeout: TIMEOUT, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024 });
  interrupted.signal.addEventListener('abort', () => opening.child.kill('SIGKILL'));
  const { stdout: dom, stderr, killed } = await opening.catch((error) => {
    if (error.killed && error.code === null) return error; // out of time
    throw error;
  });
  interrupted.signal.throwIfAborted();
  return { dom, stderr, killed };
}

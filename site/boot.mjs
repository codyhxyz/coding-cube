// Opens the built page in headless Chrome and fails unless the cube comes up. smoke.mjs
// reads the source as `npm start` serves it; this is the only check of the bundle strangers
// get. Chrome is on the CI image and on any Mac this is worked on, so nothing is installed.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MIN_FACE_COUNT } from '../public/app/face-count.js';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const chrome = process.env.CHROME
  || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const file = path.join(dist, pathname === '/' ? 'index.html' : pathname);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const profile = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-boot-'));

try {
  const { stdout: dom, stderr } = await promisify(execFile)(chrome, [
    '--headless',
    '--dump-dom',
    '--virtual-time-budget=5000',
    '--enable-logging=stderr',
    '--no-first-run',
    `--user-data-dir=${profile}`,
    `http://127.0.0.1:${server.address().port}/`,
  ], { timeout: 45_000, maxBuffer: 32 * 1024 * 1024 });

  const uncaught = stderr.split('\n').filter((line) => /CONSOLE.*Uncaught/.test(line));
  const terminals = dom.match(/class="xterm-helper-textarea"/g)?.length ?? 0;
  if (uncaught.length || terminals !== MIN_FACE_COUNT) {
    throw new Error([`the built page did not come up: ${terminals} of ${MIN_FACE_COUNT} terminals`, ...uncaught].join('\n  '));
  }
  console.log(`Built page boots: ${terminals} terminals, no uncaught errors`);
} finally {
  server.close();
  server.closeAllConnections();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

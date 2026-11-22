import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { unpackTar } from 'modern-tar';

// Exercise the built site at its real origin, with empty browser storage. Only
// static assets are intercepted; the Node runtime and npm packages are real.
execFileSync(process.execPath, ['site/build.mjs'], { stdio: 'inherit' });
const root = path.resolve('site/dist');
const headers = await readFile(path.join(root, '_headers'), 'utf8');
assert.match(headers, /Cross-Origin-Opener-Policy: same-origin/);
assert.match(headers, /Cross-Origin-Embedder-Policy: require-corp/);
assert.match(headers, /Referrer-Policy: strict-origin-when-cross-origin/);
const engine = process.env.BROWSER === 'webkit' ? webkit : chromium;
const browser = await engine.launch({
  headless: true,
  ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}),
});
const origin = 'https://codingcube.codyh.xyz';
const errors = [];
const privateRequests = [];
let commandIndex = 0;
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' };

async function visit({ blockRuntime = false, blockStorage = false, stallRuntime = false, rejectSpawns = false, runtimeGate, mobile = false, context } = {}) {
  context ??= await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, hasTouch: true } : {});
  if (blockStorage) await context.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Storage denied'); } });
  });
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (/^\/(session|prepare|mint|health|api)(\/|$)/.test(url.pathname)) privateRequests.push(url.pathname);
    if (url.pathname.includes('/webcontainer/')) {
      if (blockRuntime) { await route.abort(); return; }
      if (stallRuntime) return; // Deliberately never answer: the app must recover.
      if (runtimeGate) await runtimeGate;
    }
    const target = path.resolve(root, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
    if (!target.startsWith(root + path.sep)) { await route.abort(); return; }
    try {
      let body = await readFile(target);
      if (url.pathname === '/app/terminals.js') {
        // Expose the existing instance solely to inspect xterm's rendered buffer.
        body = Buffer.from(body.toString().replace('this.slot = slot;', 'this.slot = slot; window.__fleet = this;'));
      }
      if (rejectSpawns && url.pathname === '/vendor/webcontainer/1.6.4/index.js') {
        body = Buffer.from(body.toString() + `
const originalSpawn = WebContainer.prototype.spawn;
WebContainer.prototype.spawn = function(command, args, options) {
  if (command === 'jsh' && !Array.isArray(args) && (${JSON.stringify(rejectSpawns)} !== 'one' || args.env.CUBE_FACE === 'Fore')) return Promise.reject(new Error('Test: shell launch denied'));
  return originalSpawn.call(this, command, args, options);
};`);
      }
      await route.fulfill({ body, headers: {
        'Content-Type': types[path.extname(target)] || 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        // StackBlitz uses the embedding origin during runtime initialization.
        // no-referrer blocks its frame under COEP; never send paths or tokens.
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      } });
    } catch {
      await route.fulfill({ status: 404, body: 'not found' });
    }
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  if (process.env.DEBUG_SANDBOX) page.on('console', (message) => console.log(message.type(), message.text()));
  if (process.env.DEBUG_SANDBOX) page.on('requestfailed', (request) => console.log('request failed', request.url(), request.failure()));
  page.on('request', (request) => {
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(request.url())) privateRequests.push(request.url());
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fleet?.entries.size === 6);
  return page;
}

async function hasOutput(page, face, expected, timeout = 60_000) {
  await page.waitForFunction(({ face, expected }) => {
    const buffer = window.__fleet.entries.get(face)?.term.buffer.active;
    return buffer && Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true)).join('\n').includes(expected);
  }, { face, expected }, { timeout }).catch(async (error) => {
    console.error(await page.evaluate((face) => {
      const buffer = window.__fleet.entries.get(face)?.term.buffer.active;
      return {
        banner: document.querySelector('#status-banner-text').textContent,
        terminal: buffer && Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true)).join('\n'),
      };
    }, face));
    throw error;
  });
}

async function command(page, face, text, expected, timeout, waitPrompt = true) {
  const button = page.locator(`#port-list [data-face="${face}"]`);
  if (!await button.isVisible() && await page.locator('[data-key="release"]').isVisible()) {
    await page.locator('[data-key="release"]').click();
  }
  if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
  await page.locator(`#terminal-${face} .xterm-helper-textarea`).focus();
  const marker = `cube-command-${++commandIndex}-done`;
  await page.keyboard.type(waitPrompt ? `${text}; echo ${marker}` : text);
  await page.keyboard.press('Enter');
  if (expected) await hasOutput(page, face, expected, timeout);
  if (waitPrompt) await hasOutput(page, face, `\n${marker}\n`, timeout);
  if (waitPrompt) await page.waitForFunction((face) => {
    const buffer = window.__fleet.entries.get(face).term.buffer.active;
    const line = buffer.getLine(buffer.baseY + buffer.cursorY).translateToString(true).trim();
    return line === '❯' || /^(fore|aft|starboard|port|crown|keel) \$$/.test(line);
  }, face);
}

async function ready(page) {
  await page.waitForFunction(() => document.querySelector('#status-banner-text').textContent.includes('Browser workspace'), null, { timeout: 60_000 });
  assert.equal(await page.locator('.xterm').count(), 6);
  assert.equal(await page.locator('#wake').isVisible(), false);
}

async function checkPortableShell(page) {
  await page.waitForFunction(() => document.querySelector('#status-banner-text').textContent.includes('Shell sandbox'), null, { timeout: 70_000 });
  await command(page, 0, 'echo portable-42 > portable.txt');
  await command(page, 1, 'cat portable.txt | tr a-z A-Z', 'PORTABLE-42');
  await command(page, 0, 'mkdir subdir && cd subdir && pwd', '/home/cube/subdir');
  await command(page, 0, 'pwd', '/home/cube/subdir');
  await command(page, 0, `echo 'echo scripting | tr a-z A-Z' > sample.sh`);
  await command(page, 0, 'bash sample.sh', 'SCRIPTING');
  await command(page, 0, 'sleep 20', undefined, undefined, false);
  await page.keyboard.press('Control+c');
  await command(page, 0, 'echo interrupt-ok', 'interrupt-ok');
  const download = page.waitForEvent('download');
  await page.locator('#sandbox-download').click();
  const archive = await download;
  assert.equal(archive.suggestedFilename(), 'coding-cube.tar');
  const entries = await unpackTar(new Uint8Array(await readFile(await archive.path())));
  assert.equal(new TextDecoder().decode(entries.find((entry) => entry.header.name === 'portable.txt')?.data), 'portable-42\n');
  assert.equal(await page.locator('#wake').isVisible(), false);
}

async function checkNodeWorkspace() {
  const page = await visit();
  // This can arrive before boot finishes: no keystrokes may be lost at startup.
  await command(page, 0, `node -e "console.log('browser-' + (6 * 7))"`, 'browser-42');
  await ready(page);
  if (process.env.SCREENSHOTS) {
    await mkdir(process.env.SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.SCREENSHOTS, 'sandbox-desktop.png') });
  }
  for (const [face, name] of ['Fore', 'Aft', 'Starboard', 'Port', 'Crown', 'Keel'].entries()) {
    await command(page, face, `node -e "console.log('face-' + process.env.CUBE_FACE)"`, `face-${name}`);
  }
  await command(page, 0, `echo shared-42 > shared.txt`);
  await command(page, 1, 'cat shared.txt', 'shared-42');
  await command(page, 0, 'mkdir -p subdir && cd subdir && pwd', '/cube/subdir');
  await command(page, 1, 'pwd', '/home/cube');
  await command(page, 0, 'cd ..');
  await command(page, 0, 'npm install lodash', 'added 1 package', 120_000);
  await command(page, 1, `node -e "console.log(require('lodash').camelCase('GO CUBE'))"`, 'goCube');
  await command(page, 2, `node -e "setInterval(() => console.log('tick-' + 123), 100)"`, 'tick-123', undefined, false);
  await page.keyboard.press('Control+c');
  await command(page, 2, `node -e "console.log('interrupt-' + 'ok')"`, 'interrupt-ok');

  // Rebuilding the prism retains each shell's cwd and running processes.
  await command(page, 0, 'cd subdir');
  await page.evaluate(() => {
    const slider = document.querySelector('#face-count');
    slider.value = '8';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => window.__fleet.entries.size === 8);
  await command(page, 0, 'pwd', '/cube/subdir');
  await command(page, 6, 'cat shared.txt', 'shared-42');
  await page.evaluate(() => {
    const slider = document.querySelector('#face-count');
    slider.value = '6';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => window.__fleet.entries.size === 6);
  await command(page, 3, 'exit', 'Shell finished.', undefined, false);
  await page.keyboard.press('Enter');
  await command(page, 3, `node -e "console.log('restarted-' + 42)"`, 'restarted-42');

  // Source files and package manifests persist; dependency downloads do not.
  await page.waitForFunction(async () => {
    const url = document.querySelector('script[type="module"]').src.replace('main.js', 'browser-sandbox.js');
    const module = await import(url);
    await module.saveWorkspace();
    return module.sandboxStatus.storage === 'saved';
  });
  const download = page.waitForEvent('download');
  await page.locator('#sandbox-download').click();
  assert.equal((await download).suggestedFilename(), 'coding-cube.zip');
  await page.reload();
  await ready(page);
  await command(page, 0, 'cat shared.txt', 'shared-42');
  await command(page, 1, `node -e "console.log('restored-' + Boolean(require('./package.json').dependencies.lodash))"`, 'restored-true');
  await command(page, 1, `node -e "console.log('deps-' + require('fs').existsSync('node_modules/lodash'))"`, 'deps-false');

  const second = await visit({ context: page.context() });
  await ready(second);
  assert.match(await second.locator('#status-banner-text').textContent(), /Files last for this tab/);
  await command(second, 0, 'cat shared.txt', 'shared-42');
  await second.close();
  await page.context().close();

  const temporary = await visit({ blockStorage: true, mobile: true });
  await ready(temporary);
  assert.match(await temporary.locator('#status-banner-text').textContent(), /Files last for this tab/);
  await command(temporary, 0, `node -e "console.log('mobile-' + 42)"`, 'mobile-42');
  if (process.env.SCREENSHOTS) {
    await mkdir(process.env.SCREENSHOTS, { recursive: true });
    await temporary.screenshot({ path: path.join(process.env.SCREENSHOTS, 'sandbox-mobile.png') });
  }
  await temporary.context().close();

  let release;
  const runtimeGate = new Promise((resolve) => { release = resolve; });
  const resizing = await visit({ runtimeGate });
  await command(resizing, 0, `node -e "console.log('queued-' + 42)"`, undefined, undefined, false);
  await resizing.evaluate(() => {
    const slider = document.querySelector('#face-count');
    slider.value = '8';
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  });
  release();
  await hasOutput(resizing, 0, 'queued-42');
  await resizing.context().close();

  const partial = await visit({ rejectSpawns: 'one' });
  await hasOutput(partial, 0, 'fore $');
  await command(partial, 0, 'echo partial-portable > partial.txt');
  await command(partial, 1, `node -e "require('fs').writeFileSync('node.txt', 'node-file')"`);
  assert.equal(await partial.locator('#sandbox-download').textContent(), 'Download Node.js files');
  const basicDownload = partial.waitForEvent('download');
  await partial.locator('#sandbox-shell-download').click();
  const archive = await basicDownload;
  const entries = await unpackTar(new Uint8Array(await readFile(await archive.path())));
  assert.equal(new TextDecoder().decode(entries.find((entry) => entry.header.name === 'partial.txt')?.data), 'partial-portable\n');
  const nodeDownload = partial.waitForEvent('download');
  await partial.locator('#sandbox-download').click();
  assert.equal((await nodeDownload).suggestedFilename(), 'coding-cube.zip');
  await partial.context().close();
}

try {
  if (engine === chromium) await checkNodeWorkspace();
  else {
    const probe = await visit();
    await probe.waitForFunction(() => /Browser workspace|Shell sandbox/.test(document.querySelector('#status-banner-text').textContent), null, { timeout: 70_000 });
    const supportsNode = (await probe.locator('#status-banner-text').textContent()).includes('Browser workspace');
    await probe.context().close();
    if (supportsNode) await checkNodeWorkspace();
    else {
      const safari = await visit({ mobile: true });
      await checkPortableShell(safari);
      await safari.context().close();
    }
  }

  for (const options of [{ blockRuntime: true }, { stallRuntime: true }, ...(engine === chromium ? [{ rejectSpawns: true }] : [])]) {
    const fallback = await visit(options);
    await checkPortableShell(fallback);
    await fallback.context().close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(privateRequests, [], 'an unpaired visitor must never contact a private host');
  console.log(engine === chromium
    ? 'browser sandbox ok: six real shells, npm, shared files, reload, resize, interrupt, storage denial, blocked/stalled runtime'
    : 'WebKit browser sandbox ok: supported runtime, shared files, export, blocked/stalled runtime');
} finally {
  await browser.close();
}

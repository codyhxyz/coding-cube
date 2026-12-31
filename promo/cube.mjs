// Films the REAL Coding Cube page (the built site), frame by frame. Terminal contents are a recording
// of real sessions, delivered through the page's own WebSocket path; only the clock is ours.
import { chromium } from 'playwright'; import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const here = import.meta.dirname; const SITE = path.join(here, '../site/dist');
if (!fs.existsSync(SITE)) throw new Error('Build the site first: node site/build.mjs');
const OUT = path.join(here, 'out'); fs.mkdirSync(OUT, { recursive: true });
 const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/json' };
const session = JSON.parse(fs.readFileSync(path.join(here, 'session.json')));
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x').pathname; 
  if (u === '/health') return r.setHeader('content-type', 'application/json'), r.end('{"ok":true,"service":"coding-cube"}');
  if (u === '/api/host/info') return r.setHeader('content-type', 'application/json'), r.end('{}');
  const f = path.join(SITE, u === '/' ? 'index.html' : u); if (!fs.existsSync(f)) return r.writeHead(404), r.end();
  r.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); r.end(fs.readFileSync(f));
}).listen(0, '127.0.0.1'); await new Promise((ok) => server.on('listening', ok));
const url = `http://127.0.0.1:${server.address().port}/`;
export const CSS = `.masthead,.dock,.controls,.key-row,.swipe-ready{display:none!important}
.viewport{inset:0!important} *{transition:none!important} .xterm-scrollable-element>.scrollbar{opacity:0!important}
#cap{position:fixed;z-index:9;inset:0;pointer-events:none;color:#eef3f9;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif}`;
export async function open({ width, height, scale, cube = 580, css = '', rec = session }) {
  const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const p = await b.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  p.on('pageerror', (e) => console.error('PAGE', e.message));
  await p.addInitScript(() => {
    const S = (window.__socks = {});
    window.WebSocket = class extends EventTarget {
      static OPEN = 1; static CONNECTING = 0; static CLOSED = 3; static CLOSING = 2;
      constructor(u) { super(); this.readyState = 0; this.binaryType = 'arraybuffer'; this.face = Number(new URL(u, location).searchParams.get('face')); S[this.face] = this; setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }, 0); }
      send() {} close() {}
      push(d) { this.dispatchEvent(new MessageEvent('message', { data: d })); }
    };
    document.hasFocus = () => true;
    const gc = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, ...a) { return k === 'webgl2' ? null : gc.call(this, k, ...a); }; // xterm's DOM renderer: sharp at any scale, and visible headless
  });
  await p.goto(url); await p.waitForFunction(() => Object.keys(window.__socks).length === 6, null, { timeout: 15000 });
  await p.addStyleTag({ content: `:root{--cube:${cube}px!important}` + CSS + css });
  await p.evaluate(() => { const c = document.createElement('div'); c.id = 'cap'; document.body.append(c); });
  // Stop the page's own drift; the camera drives the same three custom properties the page does.
  await p.evaluate(() => { const g = document.getElementById('zero-gravity'); g.checked = false; g.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(700);
  const sent = rec.map(() => 0);
  const feed = async (sec) => { // sec: recording time, or one per face
    const chunks = rec.map((r, i) => { let s = ''; const T = (Array.isArray(sec) ? sec[i] : sec) * 1000; while (sent[i] < r.length && r[sent[i]][0] <= T) s += r[sent[i]++][1]; return s; });
    await p.evaluate((c) => { c.forEach((d, i) => d && window.__socks[i].push(d)); }, chunks);
  };
  return { b, p, feed };
}
export const ease = (x) => { x = Math.max(0, Math.min(1, x)); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
export const out = (x) => { x = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - x, 4); };
export const mix = (a, b, x) => a + (b - a) * x;
/** keys: [[t, {rx, ry, z, x, y}], ...], eased between. */
export const track = (keys) => (t) => { let i = 0; while (i < keys.length - 2 && t > keys[i + 1][0]) i++; const [t0, a] = keys[i], [t1, b] = keys[i + 1] || keys[i]; const e = ease((t - t0) / ((t1 - t0) || 1)); return Object.fromEntries(Object.keys(a).map((k) => [k, mix(a[k], b[k], e)])); };
export const draw = (p, cam, cap = '', extra = '') => p.evaluate(([c, cap, extra]) => {
  const r = document.getElementById('rig'); r.style.setProperty('--rx', c.rx + 'deg'); r.style.setProperty('--ry', c.ry + 'deg'); r.style.setProperty('--scale', c.z); r.style.translate = `${c.x || 0}px ${c.y || 0}px`;
  const el = document.getElementById('cap'); if (el.__h !== cap) { el.innerHTML = cap; el.__h = cap; }
  if (extra) (0, eval)(extra);
  return new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
}, [cam, cap, extra]);
/** Splits the film into parallel segments; each replays the recording up to its start. */
export async function film({ name, seconds, fps = 60, width, height, scale, cube, css, at, music, workers = 4 }) {
  const dir = path.join(OUT, `frames-${name}`), wav = path.join(OUT, `${music}-${width}.wav`); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir); const total = Math.round(seconds * fps); const t0 = Date.now();
  await Promise.all(Array.from({ length: workers }, async (_, w) => {
    const { b, p, feed } = await open({ width, height, scale, cube, css });
    for (let f = Math.floor(total * w / workers); f < Math.floor(total * (w + 1) / workers); f++) {
      const { cam, cap, rec: T, extra } = at(f / fps, width < height); await feed(T); await draw(p, cam, cap, extra);
      await p.screenshot({ path: `${dir}/${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 95 });
    }
    await b.close();
  }));
  execFileSync('uv', ['run', '-q', path.join(here, 'music.py'), music, wav]);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', `${dir}/%05d.jpg`, '-i', wav, '-vf', `scale=${width}:${height}:flags=lanczos:in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p`, '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', path.join(OUT, `${name}.mp4`)]);
  fs.rmSync(dir, { recursive: true }); fs.rmSync(wav);
  console.log(name, total, 'frames', ((Date.now() - t0) / 1000).toFixed(1) + 's');
}
export const done = () => server.close();

// Six windows in a pile that lay themselves flat and fold into the cube. flips: [[when, which face comes to the front], ...]; lay and fold: [start, seconds].
const h = 290;
const spot = [[-250, 70], [-150, -90], [180, 100], [90, -120], [260, -30], [-60, 40]];
const net = [[0, 0], [4 * h, 0], [2 * h, 0], [-2 * h, 0], [0, -2 * h], [0, 2 * h]];
/** Each side hangs on an edge of the front one, and the back hangs on the right one, like a paper cube. */
const hinge = (f, e) => [
  `translateZ(${h}px)`,
  `translate3d(${h}px,0,${h}px) rotateY(${90 * e}deg) translateX(${2 * h}px) rotateY(${90 * e}deg) translateX(${h}px)`,
  `translate3d(${h}px,0,${h}px) rotateY(${90 * e}deg) translateX(${h}px)`,
  `translate3d(${-h}px,0,${h}px) rotateY(${-90 * e}deg) translateX(${-h}px)`,
  `translate3d(0,${-h}px,${h}px) rotateX(${90 * e}deg) translateY(${-h}px)`,
  `translate3d(0,${h}px,${h}px) rotateX(${-90 * e}deg) translateY(${h}px)`,
][f];
export const pile = (t, { flips, lay: [LAY, laying], fold: [FOLD, folding], spread }) => {
  const lay = ease((t - LAY) / laying), e = ease((t - FOLD) / folding), order = [4, 5, 2, 1, 3, 0];
  for (const [a, f] of flips) if (t >= a) { order.splice(order.indexOf(f), 1); order.push(f); }
  const last = flips.filter(([a]) => t >= a).at(-1), pop = 1 + 0.035 * (1 - out((t - last[0]) / 0.3)), front = order.at(-1);
  const list = [0, 1, 2, 3, 4, 5].map((f) => {
    const k = spread, z = h + order.indexOf(f) * 14 - 40;
    return [e > 0 ? hinge(f, e) : `translate3d(${mix(spot[f][0] * k, net[f][0], lay)}px,${mix(spot[f][1], net[f][1], lay)}px,${mix(z, h, lay)}px) scale(${mix(f === front ? pop : 1, 1, lay)})`, mix(f === front ? 1 : 0.7, 1, lay)];
  });
  return `window.__P||=[...document.querySelectorAll('.panel')];${JSON.stringify(list)}.forEach(([v,b],f)=>{const p=window.__P.find(q=>q.dataset.face==f);p.style.transform=v;p.style.filter=b<1?'brightness('+b.toFixed(3)+')':'';p.style.boxShadow='0 30px 80px rgba(0,0,0,${(0.7 * (1 - lay)).toFixed(3)})'})`;
};

/** Captions: [[from, to, html, class?], ...]. Each arrives quickly, holds, and leaves. */
export const captions = (list) => (t) => list.filter(([a, b]) => t >= a && t < b).map(([a, b, h, c = '']) => {
  const i = a <= 0 ? 1 : out((t - a) / 0.35), o = b >= 900 ? 1 : 1 - ease((t - (b - 0.2)) / 0.2);
  return `<div class="c ${c}" style="opacity:${(i * o).toFixed(3)};transform:translateY(${((1 - i) * 26).toFixed(1)}px)">${h}</div>`; }).join('');
export const TYPE = (tall) => `.c{position:absolute;left:0;right:0;top:${tall ? 76 : 64}px;text-align:center;font-weight:680;font-size:${tall ? 84 : 80}px;line-height:1.06;letter-spacing:-.028em;text-wrap:balance;padding:0 60px}
.c b{color:oklch(0.8 0.12 250);font-weight:inherit}
.end{top:auto;bottom:${tall ? 74 : 60}px;font-size:${tall ? 84 : 80}px}.end small{display:block;margin-top:18px;font-size:${tall ? 40 : 34}px;font-weight:560;letter-spacing:-.01em;color:#c3cedb}.end i{display:block;margin-top:10px;font-style:normal;font-size:${tall ? 30 : 26}px;font-weight:500;letter-spacing:0;color:#8593a5}`;
export const FORMATS = { wide: { width: 1920, height: 1080 }, tall: { width: 1080, height: 1350 } };
export const END = '<span>Coding Cube</span><small>codingcube.codyh.xyz</small><i>github.com/codyhxyz/coding-cube</i>';
export const timeline = (keys) => (t) => { let i = 0; while (i < keys.length - 2 && t > keys[i + 1][0]) i++; const [a, x] = keys[i], [b, y] = keys[i + 1]; return x + (y - x) * (t - a) / (b - a); };

// Things Will Be Different: the real page, filmed on nothing, to be put in the GTA IV trailer by gta.py.
// gta.py finds the trailer's camera moves first (track.json), makes what the cube stands in front of (behind/, for glass to
// look through), and puts the two together after. Every shot is filmed in glass, and in its own look if that is another.
// node gta.mjs [shot or frame ...]
import fs from 'node:fs'; import { execFileSync } from 'node:child_process'; import { open, draw, done, ease, out, mix } from './cube.mjs'; import { use } from './gta-use.mjs';
const { fps, shots } = JSON.parse(fs.readFileSync(`${import.meta.dirname}/gta.json`));
const DIR = `${import.meta.dirname}/out/gta`, TRACK = JSON.parse(fs.readFileSync(`${DIR}/track.json`));
const CUTS = shots.map((s) => s.at[0]).filter((f) => f >= 502); // one a beat

// The text when the cube is in the city: a busy agent's log. Eight updates a second while it is quiet; four hits a beat once the orchestra lands.
const W = ['compile', 'test', 'src/server/grid.js', 'ok', 'warning', 'render', 'patch', 'cell'];
const line = (n) => `\x1b[3${1 + n % 6}m${W[n % 8]}\x1b[0m ${W[(n * 3) % 8]} \x1b[90m${n}\x1b[0m ${W[(n * 5) % 8]} ${'abcdefghijklmnopqrstuvwxyz'.slice(0, 8 + n % 18)}`;
const times = []; const every = (a, b, step) => { for (let f = a; f < b; f += step) times.push(f); };
every(0, 502, fps / 8);
CUTS.slice(0, -1).forEach((a, i) => { const beat = (CUTS[i + 1] - a) / 4; for (let k = 0; k < 4; k++) for (let j = 0; j < (k ? 4 : 7); j++) times.push(a + k * beat + j * 0.6); });
every(913, 1120, fps / 16);
const log = Array.from({ length: 6 }, (_, face) => { let n = 40 + face * 37; return [[0, Array.from({ length: 40 }, (_, i) => line(n - 40 + i) + '\r\n').join('')], ...times.map((f) => [f / fps * 1000, `\r\x1b[K${line(++n)}\r\n\x1b[36m${'|/-\\'[n % 4]}\x1b[0m working ${n}`])]; });

const css = `html,body{background:transparent!important}
.c{position:absolute;left:0;right:0;top:850px;text-align:center;font-weight:680;font-size:84px;letter-spacing:-.028em;line-height:1}.c small{display:block;margin-top:22px;font-size:34px;font-weight:560;letter-spacing:-.01em;color:#c3cedb}
.c{color:#eef3f9}.p{position:absolute;width:40px;transform-origin:0 0;filter:drop-shadow(0 3px 5px rgba(0,0,0,.6))}.p.down{transform:scale(.86)}`;
const ARROW = '<svg viewBox="0 0 24 34" width="100%"><path d="M2 2v25l6-5.500 4.300 10 4.700-2-4.300-9.700H21z" fill="#111" stroke="#fff" stroke-width="2.200" stroke-linejoin="round"/></svg>';
/** f may fall between frames: a fast turn is several exposures. */
const at = (S, f, look) => {
  const [from, to] = S.at, sec = (f - from) / fps, u = Math.min(1, (f - from) / (to - 1 - from));
  if (S.logo) {
    const cap = ease((sec - 6.6) / 0.75), k = out(sec / 9);
    return { cam: { rx: mix(-20, -22, k), ry: mix(8, 40, k), s: 470, x: 2, y: -100 }, rec: f / fps, cap: `<div class="c" style="opacity:${cap.toFixed(3)}">Coding Cube<small>codingcube.codyh.xyz</small></div>`, whole: true, extra: '' };
  }
  if (!S.c) { const { cam, focus, hand, rec, extra = '' } = use(S.id, sec, look); return { cam, rec, whole: true, cap: hand ? `<div class="p ${hand.down ? 'down' : ''}" style="left:${hand.x.toFixed(1)}px;top:${hand.y.toFixed(1)}px">${ARROW}</div>` : '', extra: `document.querySelectorAll('.panel').forEach(e=>e.classList.toggle('is-focused',e.dataset.face==='${focus}'));${extra}` }; }
  const blast = from >= 502, T = TRACK[S.id][Math.round(u * (S.b - 1 - S.a))], turn = blast ? 0.6 * out(sec / 0.5) + 0.4 * u : u;
  return { rec: f / fps, cap: '', extra: '', cam: { rx: mix(S.r[0][0], S.r[1][0], turn), ry: mix(S.r[0][1], S.r[1][1], turn), s: S.s * T[2] * (blast ? 1 + 0.05 * (1 - out(sec / 0.4)) : 1), x: T[0] - 960, y: T[1] - 540 + (S.rise || 0) * (1 - ease(Math.min(1, u * 1.15))) } };
};
const SHUTTER = 0.5, exposures = (S, f) => { const a = at(S, f).cam, b = at(S, f + SHUTTER).cam, px = Math.max(Math.abs(a.ry - b.ry), Math.abs(a.rx - b.rx)) * Math.PI / 360 * a.s + Math.abs(a.s - b.s) / 2; return px < 9 ? 1 : Math.min(20, Math.ceil(px / 2.5)); };

// What each look needs to be filmed on its own. Clear is drawn whole by glass.glsl, words and all, so the page's own panels are put
// away, but not quite: a browser never clears a terminal it is not showing, and the next words land on the last.
const LOOK = { graphite: '.room,.lines{display:none!important}', lantern: '.lines{display:none!important}', clear: '.lines{display:none!important}.panel{opacity:.002}', hairline: 'html,body{background:#cfdce0!important}.port-button{letter-spacing:-.01em}' };
const looks = (S) => [...new Set(['clear', S.look ?? 'graphite'])];

const args = process.argv.slice(2), wanted = (S, f) => !args.length || args.includes(S.id) || args.includes(String(f)), jobs = [], all = [];
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(`${DIR}/turn.json`, JSON.stringify(Object.fromEntries(shots.filter((S) => !S.c).map((S) => [S.id, Array.from({ length: S.at[1] - S.at[0] }, (_, i) => { const { rx, ry } = at(S, S.at[0] + i).cam; return [rx, ry]; })])))); // gta.py turns the city with the hand
for (const S of shots.filter((s) => !s.empty)) { const F = []; for (let f = S.at[0]; f < S.at[1]; f++) if (wanted(S, f)) F.push(f); all.push(...F); for (const look of looks(S)) for (let i = 0; i < F.length; i += 60) jobs.push([S, look, F.slice(i, i + 60)]); }
const t0 = Date.now(); execFileSync('uv', ['run', '-q', `${import.meta.dirname}/gta.py`, 'behind', ...all.map(String)], { stdio: 'inherit' });
if (!args.length || args.includes('windows')) { // the terminals on the buildings: faces of the real page, one by one. n_k.png is window n at moment k
  fs.rmSync(`${DIR}/windows`, { recursive: true, force: true }); fs.mkdirSync(`${DIR}/windows`);
  await Promise.all([[log, 420, [2, 2.4, 2.8, 3.2], [0, 1, 2, 3, 4, 5]], [undefined, 580, [18.4, 19.2, 24.2, 25.2], [2, 0, 3, 4]], [undefined, 580, [38.2, 39.0, 41.0, 42.8], [1, 4]]].map(async ([rec, cube, at, faces], g) => {
    const { b, p, feed } = await open({ width: 600, height: 600, scale: 1, cube, css: css + LOOK.graphite, ...(rec ? { rec } : {}) });
    for (const [k, t] of at.entries()) { await feed(t); for (const i of faces) { await draw(p, { rx: 0, ry: 0, z: 1, x: 0, y: 0 }, '', `document.querySelectorAll('.panel').forEach(e=>{e.style.transform='translateZ(0)';e.style.setProperty('--shade','#040507');e.style.display=e.dataset.face==='${i}'?'':'none'})`); await p.waitForTimeout(60);
      const o = 300 - cube / 2; await p.screenshot({ path: `${DIR}/windows/${g}${i}_${k}.png`, clip: { x: o, y: o, width: cube, height: cube } }); } }
    await b.close();
  }));
}
const doomed = new Set(all); for (const look of Object.keys(LOOK)) { fs.mkdirSync(`${DIR}/cube/${look}`, { recursive: true }); for (const n of fs.readdirSync(`${DIR}/cube/${look}`)) if (doomed.has(parseInt(n))) fs.rmSync(`${DIR}/cube/${look}/${n}`); }
const count = jobs.reduce((n, j) => n + j[2].length, 0);
await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift());) {
  const [S, look, F] = job, real = !S.c && !S.logo, cube = real ? 580 : 420;
  const { b, p, feed } = await open({ width: 1920, height: 1080, scale: real ? 3 : 2, cube, look, css: css + LOOK[look], ...(real ? {} : { rec: log }) });
  if (look === 'hairline') await p.evaluate(() => { window.__line = 1.5; window.__waiting.add(2); });
  for (const f of F) { if (look === 'clear') await p.evaluate(([src, smoke]) => window.__behind(src, smoke), [`/behind/${f}.jpg`, real ? 1 : 0]);
    for (let k = 0, n = exposures(S, f); k < n; k++) {
      const { cam, cap, extra, whole } = at(S, f + k / n * SHUTTER, look), box = cam.s * 0.98; if (!k) await feed(at(S, f).rec); await draw(p, { ...cam, z: cam.s / cube }, cap, extra);
      const cx = cam.x + 960, cy = cam.y + 540, x0 = whole ? 0 : Math.max(0, Math.floor(cx - box)), y0 = whole ? 0 : Math.max(0, Math.floor(cy - box)), x1 = whole ? 1920 : Math.min(1920, Math.ceil(cx + box)), y1 = whole ? 1080 : Math.min(1080, Math.ceil(cy + box));
      await p.screenshot({ path: `${DIR}/cube/${look}/${f}_${k}_${x0}_${y0}.png`, omitBackground: look !== 'hairline', clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
    } }
  await b.close();
} }));
console.log(count, 'frames', ((Date.now() - t0) / 1000).toFixed(1) + 's'); done();

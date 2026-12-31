// Things Will Be Different: the real page, filmed on nothing, to be put in the GTA IV trailer by gta.py.
// gta.py finds the trailer's camera moves first (track.json) and puts Liberty City behind these frames after.
// node gta.mjs [shot or frame ...]
import fs from 'node:fs'; import { open, draw, done, ease, out, mix } from './cube.mjs'; import { use } from './gta-use.mjs';
const { fps, shots } = JSON.parse(fs.readFileSync(`${import.meta.dirname}/gta.json`));
const DIR = `${import.meta.dirname}/out/gta`, TRACK = JSON.parse(fs.readFileSync(`${DIR}/track.json`));
const CUTS = shots.map((s) => s.at[0]).filter((f) => f >= 502); // one a beat

// The text when the cube is in the city: a busy agent's log. Eight updates a second while it is quiet; four hits a beat once the orchestra lands.
const W = ['compile', 'test', 'src/server/grid.js', 'ok', 'warning', 'render', 'patch', 'cell'];
const line = (n) => `\x1b[3${1 + n % 6}m${W[n % 8]}\x1b[0m ${W[(n * 3) % 8]} \x1b[90m${n}\x1b[0m ${W[(n * 5) % 8]} ${'abcdefghijklmnopqrstuvwxyz'.slice(0, 8 + n % 18)}`;
const times = []; const every = (a, b, step) => { for (let f = a; f < b; f += step) times.push(f); };
every(0, 502, fps / 8);
CUTS.slice(0, -1).forEach((a, i) => { const beat = (CUTS[i + 1] - a) / 4; for (let k = 0; k < 4; k++) for (let j = 0; j < (k ? 4 : 7); j++) times.push(a + k * beat + j * 0.6); });
every(913, 1080, fps / 16);
const log = Array.from({ length: 6 }, (_, face) => { let n = 40 + face * 37; return [[0, Array.from({ length: 40 }, (_, i) => line(n - 40 + i) + '\r\n').join('')], ...times.map((f) => [f / fps * 1000, `\r\x1b[K${line(++n)}\r\n\x1b[36m${'|/-\\'[n % 4]}\x1b[0m working ${n}`])]; });

const css = `html,body{background:transparent!important}.shader-field{display:none}
.c{position:absolute;left:0;right:0;top:850px;text-align:center;font-weight:680;font-size:84px;letter-spacing:-.028em;line-height:1}.c small{display:block;margin-top:22px;font-size:34px;font-weight:560;letter-spacing:-.01em;color:#c3cedb}
.p{position:absolute;width:40px;transform-origin:0 0;filter:drop-shadow(0 3px 5px rgba(0,0,0,.6))}.p.down{transform:scale(.86)}`;
const ARROW = '<svg viewBox="0 0 24 34" width="100%"><path d="M2 2v25l6-5.500 4.300 10 4.700-2-4.300-9.700H21z" fill="#111" stroke="#fff" stroke-width="2.200" stroke-linejoin="round"/></svg>';
/** f may fall between frames: a fast turn is several exposures. */
const at = (S, f) => {
  const [from, to] = S.at, sec = (f - from) / fps, u = Math.min(1, (f - from) / (to - 1 - from));
  if (S.logo) { // edges first, then the text, then the faces close over the skyline
    const text = ease((sec - 2.7) / 1.0), face = ease((sec - 4.9) / 1.3), cap = ease((sec - 5.7) / 0.75), k = out(sec / 9);
    return { cam: { rx: mix(-20, -22, k), ry: mix(8, 40, k), s: 470, x: 2, y: -100 }, rec: f / fps, cap: `<div class="c" style="opacity:${cap.toFixed(3)}">Coding Cube<small>codingcube.codyh.xyz</small></div>`, whole: true,
      extra: `document.getElementById('rig').style.setProperty('--face-opacity',${face.toFixed(3)});document.querySelectorAll('.panel>*').forEach(e=>e.style.opacity=${text.toFixed(3)});document.querySelectorAll('.panel').forEach(e=>e.style.borderColor='rgba(255,255,255,${(0.9 - 0.6 * face).toFixed(3)})')` };
  }
  if (!S.c) { const { cam, focus, hand, rec } = use(S.id, sec); return { cam, rec, whole: true, cap: hand ? `<div class="p ${hand.down ? 'down' : ''}" style="left:${hand.x.toFixed(1)}px;top:${hand.y.toFixed(1)}px">${ARROW}</div>` : '', extra: `document.querySelectorAll('.panel').forEach(e=>e.classList.toggle('is-focused',e.dataset.face==='${focus}'))` }; }
  const blast = from >= 502, T = TRACK[S.id][Math.round(u * (S.b - 1 - S.a))], turn = blast ? 0.6 * out(sec / 0.5) + 0.4 * u : u;
  return { rec: f / fps, cap: '', extra: '', cam: { rx: mix(S.r[0][0], S.r[1][0], turn), ry: mix(S.r[0][1], S.r[1][1], turn), s: S.s * T[2] * (blast ? 1 + 0.05 * (1 - out(sec / 0.4)) : 1), x: T[0] - 960, y: T[1] - 540 + (S.rise || 0) * (1 - ease(Math.min(1, u * 1.15))) } };
};
const SHUTTER = 0.5, exposures = (S, f) => { const a = at(S, f).cam, b = at(S, f + SHUTTER).cam, px = Math.max(Math.abs(a.ry - b.ry), Math.abs(a.rx - b.rx)) * Math.PI / 360 * a.s + Math.abs(a.s - b.s) / 2; return px < 9 ? 1 : Math.min(20, Math.ceil(px / 2.5)); };

const args = process.argv.slice(2), wanted = (S, f) => !args.length || args.includes(S.id) || args.includes(String(f)), jobs = [];
for (const S of shots) { const F = []; for (let f = S.at[0]; f < S.at[1]; f++) if (wanted(S, f)) F.push(f); while (F.length) jobs.push([S, F.splice(0, 60)]); }
fs.mkdirSync(`${DIR}/cube`, { recursive: true });
const doomed = new Set(jobs.flatMap(([, F]) => F)), t0 = Date.now(); for (const n of fs.readdirSync(`${DIR}/cube`)) if (doomed.has(parseInt(n))) fs.rmSync(`${DIR}/cube/${n}`);
await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift());) {
  const [S, F] = job, real = !S.c && !S.logo, cube = real ? 580 : 420;
  const { b, p, feed } = await open({ width: 1920, height: 1080, scale: 2, cube, css: css + (real ? '' : '.xterm,.xterm *{background-color:transparent!important}'), ...(real ? {} : { rec: log }) });
  for (const f of F) for (let k = 0, n = exposures(S, f); k < n; k++) {
    const { cam, cap, extra, whole } = at(S, f + k / n * SHUTTER), box = cam.s * 0.98; if (!k) await feed(at(S, f).rec); await draw(p, { ...cam, z: cam.s / cube }, cap, extra);
    const cx = cam.x + 960, cy = cam.y + 540, x0 = whole ? 0 : Math.max(0, Math.floor(cx - box)), y0 = whole ? 0 : Math.max(0, Math.floor(cy - box)), x1 = whole ? 1920 : Math.min(1920, Math.ceil(cx + box)), y1 = whole ? 1080 : Math.min(1080, Math.ceil(cy + box));
    await p.screenshot({ path: `${DIR}/cube/${f}_${k}_${x0}_${y0}.png`, omitBackground: true, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
  }
  await b.close();
} }));
console.log(doomed.size, 'frames', ((Date.now() - t0) / 1000).toFixed(1) + 's'); done();

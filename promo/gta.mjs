// Things Will Be Different: the real page, filmed on nothing, one shot per shot of the GTA IV trailer.
// gta.py finds the camera moves first (track.json) and puts Liberty City behind these frames after.
import fs from 'node:fs'; import { open, draw, done, ease, out, mix } from './cube.mjs';
const { fps, frames, cube, shots } = JSON.parse(fs.readFileSync(`${import.meta.dirname}/gta.json`));
const DIR = `${import.meta.dirname}/out/gta`, TRACK = JSON.parse(fs.readFileSync(`${DIR}/track.json`));
const CUTS = [...shots.filter((s) => s.a >= 502 && s.a <= 914).map((s) => s.a)]; // one cut a beat, from the first blast to the bridge

// The text: a busy agent's log. Eight updates a second while it is quiet; four hits a beat once the orchestra lands.
const W = ['compile', 'test', 'src/server/grid.js', 'ok', 'warning', 'render', 'patch', 'cell'];
const line = (n) => `\x1b[3${1 + n % 6}m${W[n % 8]}\x1b[0m ${W[(n * 3) % 8]} \x1b[90m${n}\x1b[0m ${W[(n * 5) % 8]} ${'abcdefghijklmnopqrstuvwxyz'.slice(0, 8 + n % 18)}`;
const times = []; const every = (a, b, step) => { for (let f = a; f < b; f += step) times.push(f); };
every(0, 502, fps / 8);
CUTS.slice(0, -1).forEach((a, i) => { const beat = (CUTS[i + 1] - a) / 4; for (let k = 0; k < 4; k++) for (let j = 0; j < (k ? 4 : 7); j++) times.push(a + k * beat + j * 0.6); });
every(914, 1400, fps / 9); every(1400, 1500, fps / 16);
const rec = Array.from({ length: 6 }, (_, face) => { let n = 40 + face * 37; return [[0, Array.from({ length: 40 }, (_, i) => line(n - 40 + i) + '\r\n').join('')], ...times.map((f) => [f / fps * 1000, `\r\x1b[K${line(++n)}\r\n\x1b[36m${'|/-\\'[n % 4]}\x1b[0m working ${n}`])]; });

const css = `html,body{background:transparent!important}.shader-field{display:none}.xterm,.xterm *{background-color:transparent!important}
.c{position:absolute;left:0;right:0;top:850px;text-align:center;font-weight:680;font-size:84px;letter-spacing:-.028em;line-height:1}.c small{display:block;margin-top:22px;font-size:34px;font-weight:560;letter-spacing:-.01em;color:#c3cedb}`;
const at = (S, f) => {
  const u = (f - S.a) / (S.b - 1 - S.a), sec = (f - S.a) / fps, blast = S.a >= 502 && S.a < 914, T = TRACK[S.id][f - S.a];
  const turn = blast ? 0.6 * out(sec / 0.55) + 0.4 * u : S.logo ? out(sec / 9) : u;
  const size = S.s * T[2] * (blast ? 1 + 0.05 * (1 - out(sec / 0.4)) : 1);
  const cam = { rx: mix(S.r[0][0], S.r[1][0], turn), ry: mix(S.r[0][1], S.r[1][1], turn), z: size / cube, x: T[0] - 960, y: T[1] - 540 + (S.rise || 0) * (1 - ease(Math.min(1, u * 1.15))) };
  if (!S.logo) return { cam, cap: '', extra: '', box: size * 0.98, on: 1 };
  // The logo: edges first, then the text, then the faces close over the skyline.
  const text = ease((f - 1415) / 30), face = ease((f - 1462) / 40), cap = ease((f - 1496) / 22);
  return { cam, cap: `<div class="c" style="opacity:${cap.toFixed(3)}">Coding Cube<small>codingcube.codyh.xyz</small></div>`, box: 0,
    extra: `document.getElementById('rig').style.setProperty('--face-opacity',${face.toFixed(3)});document.querySelectorAll('.panel>*').forEach(e=>e.style.opacity=${text.toFixed(3)});document.querySelectorAll('.panel').forEach(e=>e.style.borderColor='rgba(255,255,255,${(0.9 - 0.6 * face).toFixed(3)})')` };
};

const only = process.argv.slice(2).map(Number); // frame numbers, for stills
const jobs = shots.flatMap((S) => Array.from({ length: S.b - S.a }, (_, i) => [S, S.a + i])).filter(([, f]) => !only.length || only.includes(f));
fs.mkdirSync(`${DIR}/cube`, { recursive: true });
for (const n of fs.readdirSync(`${DIR}/cube`)) if (!only.length || only.includes(parseInt(n))) fs.rmSync(`${DIR}/cube/${n}`); // a shot that moved leaves a second render behind
const N = Math.min(4, jobs.length), t0 = Date.now();
await Promise.all(Array.from({ length: N }, async (_, w) => {
  const { b, p, feed } = await open({ width: 1920, height: 1080, scale: 2, cube, css, rec });
  for (const [S, f] of jobs.slice(Math.floor(jobs.length * w / N), Math.floor(jobs.length * (w + 1) / N))) {
    const { cam, cap, extra, box } = at(S, f); await feed(f / fps); await draw(p, cam, cap, extra);
    const cx = cam.x + 960, cy = cam.y + 540, x0 = box ? Math.max(0, Math.floor(cx - box)) : 0, y0 = box ? Math.max(0, Math.floor(cy - box)) : 0, x1 = box ? Math.min(1920, Math.ceil(cx + box)) : 1920, y1 = box ? Math.min(1080, Math.ceil(cy + box)) : 1080;
    await p.screenshot({ path: `${DIR}/cube/${f}_${x0}_${y0}.png`, omitBackground: true, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
  }
  await b.close();
}));
console.log(jobs.length, 'frames', ((Date.now() - t0) / 1000).toFixed(1) + 's'); done();

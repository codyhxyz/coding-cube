// Things Will Be Different: the real page, filmed on nothing. gta-shots.mjs says what happens; gta.py puts Liberty City behind it.
// node gta.mjs [shot or frame ...]
import fs from 'node:fs'; import { open, draw, done } from './cube.mjs'; import { SHOTS } from './gta-shots.mjs';
const { fps, shots } = JSON.parse(fs.readFileSync(`${import.meta.dirname}/gta.json`)), DIR = `${import.meta.dirname}/out/gta/cube`;
const BASE = `html,body{background:transparent!important}.shader-field{display:none}.xterm,.xterm *:not(span){background-color:transparent!important}
.xterm-rows span{font-size:12.9px!important;letter-spacing:-.545px!important}
.c{position:absolute;left:0;right:0;top:850px;text-align:center;font-weight:680;font-size:84px;letter-spacing:-.028em;line-height:1}.c small{display:block;margin-top:22px;font-size:34px;font-weight:560;letter-spacing:-.01em;color:#c3cedb}
.p{position:absolute;width:44px;filter:drop-shadow(0 4px 6px rgba(0,0,0,.6))}.r{position:absolute;width:70px;height:70px;margin:-35px;border:4px solid rgba(255,255,255,.85);border-radius:50%}`;
const BLEED = `.panel{padding:9px 0!important}.terminal-surface{padding:8px 0!important;border-width:1px 0!important;border-radius:0!important}.panel header{margin:0 9px}`;
const INSIDE = `.viewport{perspective:900px!important}.panel{backface-visibility:visible!important}.panel:not([data-face="0"])>*{transform:scaleX(-1)}.panel[data-face="4"]>*,.panel[data-face="5"]>*{transform:scaleY(-1)!important}`;
const ARROW = '<svg viewBox="0 0 24 34" width="100%"><path d="M2 2v25l6-5.500 4.300 10 4.700-2-4.300-9.700H21z" fill="#111" stroke="#fff" stroke-width="2.200" stroke-linejoin="round"/></svg>';

const args = process.argv.slice(2), only = args.filter((a) => /^\d+$/.test(a)).map(Number), named = args.filter((a) => !/^\d+$/.test(a));
fs.mkdirSync(DIR, { recursive: true });
const jobs = shots.flatMap((S) => { const F = Array.from({ length: S.b - S.a }, (_, i) => S.a + i).filter((f) => !args.length || only.includes(f) || named.includes(S.id)); const out = []; for (let i = 0; i < F.length; i += 60) out.push([S, F.slice(i, i + 60)]); return out; });
const doomed = new Set(jobs.flatMap(([, F]) => F)); for (const n of fs.readdirSync(DIR)) if (doomed.has(parseInt(n))) fs.rmSync(`${DIR}/${n}`);

// A fast turn is many exposures of one frame, one for every few pixels the cube travels while the shutter is open.
const SHUTTER = .6, blurOf = (X, t) => { const a = X.cam(t), b = X.cam(t + SHUTTER / fps), px = Math.max(Math.abs(a.ry - b.ry), Math.abs(a.rx - b.rx)) * Math.PI / 360 * a.s + Math.abs(a.s - b.s) / 2; return Math.min(16, Math.max(1, Math.ceil(px / 6))); };
async function shoot(S, F) {
  const X = SHOTS[S.id], { b, p } = await open({ width: 1920, height: 1080, scale: 2, cube: X.cube, rec: [], css: BASE + (X.bleed ? BLEED : '') + (X.inside ? INSIDE : '') });
  // Block characters sit 2px low in their cell, which leaves seams in a picture; paint them as the cell's own background.
  await p.evaluate(() => new MutationObserver((seen) => { for (const e of new Set(seen.flatMap((m) => [...m.addedNodes]).flatMap((n) => (n.nodeType !== 1 ? [] : n.matches('span') ? [n] : [...n.querySelectorAll('span')])))) {
    const s = e.textContent; if (!/^[ ▀▄█]*[▀▄█][ ▀▄█]*$/.test(s)) continue; const col = getComputedStyle(e).color, on = [...s].map((ch, i) => [ch, i]).filter(([ch]) => ch !== ' ');
    e.style.backgroundImage = on.map(() => `linear-gradient(${col},${col})`).join(); e.style.backgroundRepeat = 'no-repeat'; e.style.backgroundSize = on.map(([ch]) => `7.3px ${ch === '█' ? 15.75 : ch === '▀' ? 7.6 : 8.25}px`).join(); e.style.backgroundPosition = on.map(([ch, i]) => `${i * 7.2}px ${ch === '▄' ? 7.5 : 0}px`).join(); e.style.color = 'transparent';
  } }).observe(document.body, { childList: true, subtree: true }));
  let faces = 6, n; const measure = () => p.evaluate(() => { const s = document.querySelector('.panel[data-face="0"] .xterm-screen'); return { C: Math.floor(s.clientWidth / 7.2 + .05), R: document.querySelector('.panel[data-face="0"] .xterm-rows').children.length }; });
  n = await measure();
  for (const f of F) for (let k = 0, exposures = blurOf(X, (f - S.a) / fps); k < exposures; k++) {
    const t = (f - S.a + k / exposures * SHUTTER) / fps, want = X.faces ? X.faces(t) : 6;
    if (want !== faces) { // the real slider
      await p.evaluate((v) => { for (const k in window.__socks) delete window.__socks[k]; const i = document.getElementById('face-count'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); }, want);
      await p.waitForFunction((v) => Object.values(window.__socks).filter((s) => s.readyState === 1).length === v, want, { timeout: 8000 }); await p.waitForTimeout(150); faces = want; n = await measure();
    }
    const scr = X.screens(t, n), text = Array.from({ length: faces }, (_, i) => '\x1b[?25l\x1b[?7l\x1b[H' + (scr[i] || ['']).slice(0, n.R).map((l) => l + '\x1b[0m\x1b[K').join('\r\n') + '\x1b[J');
    const st = X.style?.(t) ?? { edge: null, face: X.opacity ?? 1, text: 1, title: 0 }, focus = X.focus?.(t) ?? null;
    await p.evaluate(([text, st, focus]) => { text.forEach((s, i) => { const w = window.__socks[i]; if (w.__last !== s) { w.__last = s; w.push(s); } }); document.getElementById('rig').style.setProperty('--face-opacity', st.face);
      for (const e of document.querySelectorAll('.panel')) { e.classList.toggle('is-focused', Number(e.dataset.face) === focus); if (st.edge !== null) { e.style.borderColor = `rgba(255,255,255,${st.edge})`; for (const q of e.children) q.style.opacity = st.text; } } }, [text, st, focus]);
    const cam = X.cam(t), ptr = X.pointer?.(t), cap = (ptr ? `${ptr.down ? `<div class="r" style="left:${ptr.x}px;top:${ptr.y}px"></div>` : ''}<div class="p" style="left:${ptr.x}px;top:${ptr.y}px">${ARROW}</div>` : '') + (st.title ? `<div class="c" style="opacity:${st.title.toFixed(3)}">Coding Cube<small>codingcube.codyh.xyz</small></div>` : '');
    await draw(p, { rx: cam.rx, ry: cam.ry, z: cam.s / X.cube, x: cam.x, y: cam.y }, cap);
    const r = cam.s * 1.05 + 20, whole = cap || X.inside || r > 700, cx = cam.x + 960, cy = cam.y + 540, x0 = whole ? 0 : Math.max(0, Math.floor(cx - r)), y0 = whole ? 0 : Math.max(0, Math.floor(cy - r)), x1 = whole ? 1920 : Math.min(1920, Math.ceil(cx + r)), y1 = whole ? 1080 : Math.min(1080, Math.ceil(cy + r));
    await p.screenshot({ path: `${DIR}/${f}_${k}_${x0}_${y0}.png`, omitBackground: true, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
  }
  await b.close();
}
const t0 = Date.now(), queue = [...jobs]; await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = queue.shift());) await shoot(...j).catch((e) => { throw new Error(`${j[0].id}: ${e.message}`); }); }));
console.log(doomed.size, 'frames', ((Date.now() - t0) / 1000).toFixed(1) + 's'); done();

// "Which window?": six windows in a pile, then the same six with places.
import { film, done, track, captions, TYPE, FORMATS, END, ease, out, mix, timeline } from './cube.mjs';
export const seconds = 17.5;
// 0 to 4.6 the pile; 4.6 to 5.6 it lays itself out flat; 5.9 to 7.4 it folds up.
const LAY = 4.6, FOLD = 5.9, h = 290;
const flips = [[0, 0], [0.75, 3], [1.5, 1], [2.25, 2], [3.0, 5], [3.5, 0], [4.0, 3]]; // who comes to the front, and when. Never the tests.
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
const panels = (t, tall) => {
  const lay = ease((t - LAY) / 1.0), e = ease((t - FOLD) / 1.5), order = [4, 5, 2, 1, 3, 0];
  for (const [a, f] of flips) if (t >= a) { order.splice(order.indexOf(f), 1); order.push(f); }
  const last = flips.filter(([a]) => t >= a).at(-1), pop = 1 + 0.035 * (1 - out((t - last[0]) / 0.3)), front = order.at(-1);
  const list = [0, 1, 2, 3, 4, 5].map((f) => {
    const k = tall ? 0.62 : 1.15, z = h + order.indexOf(f) * 14 - 40;
    return [e > 0 ? hinge(f, e) : `translate3d(${mix(spot[f][0] * k, net[f][0], lay)}px,${mix(spot[f][1], net[f][1], lay)}px,${mix(z, h, lay)}px) scale(${mix(f === front ? pop : 1, 1, lay)})`, mix(f === front ? 1 : 0.7, 1, lay)];
  });
  return `window.__P||=[...document.querySelectorAll('.panel')];${JSON.stringify(list)}.forEach(([v,b],f)=>{const p=window.__P.find(q=>q.dataset.face==f);p.style.transform=v;p.style.filter=b<1?'brightness('+b.toFixed(3)+')':'';p.style.boxShadow='0 30px 80px rgba(0,0,0,${(0.7 * (1 - lay)).toFixed(3)})'})`;
};
const cams = (tall) => { const k = tall ? { pile: 1.0, net: 0.40, netx: -116, cube: 1.04, top: 1.42, y: 110 } : { pile: 0.96, net: 0.43, netx: -125, cube: 0.95, top: 1.2, y: 92 }; return track([
  [0, { rx: 0, ry: 0, z: k.pile * 1.05, x: 0, y: k.y }], [LAY, { rx: 0, ry: 0, z: k.pile, x: 0, y: k.y }],
  [LAY + 1.0, { rx: 0, ry: 0, z: k.net, x: k.netx, y: k.y }], [FOLD, { rx: 0, ry: 0, z: k.net, x: k.netx, y: k.y }],
  [FOLD + 1.7, { rx: -25, ry: 32, z: k.cube, x: 0, y: k.y - 10 }], [FOLD + 2.3, { rx: -25, ry: 36, z: k.cube, x: 0, y: k.y - 10 }],
  [FOLD + 3.4, { rx: -80, ry: 0, z: k.top, x: 0, y: k.y }], [FOLD + 6.3, { rx: -82, ry: 1, z: k.top * 1.03, x: 0, y: k.y }],
  [FOLD + 7.9, { rx: -24, ry: -35, z: tall ? 1.02 : 0.86, x: 0, y: tall ? -60 : -90 }], [seconds, { rx: -22, ry: -24, z: tall ? 1.02 : 0.86, x: 0, y: tall ? -60 : -90 }],
]); };
const words = captions([[0, 4.6, 'Which window has the tests?'], [5.0, 8.1, 'Give them places.'], [8.7, 12.2, 'The tests are on <b>top</b>.'], [13.4, 999, END, 'end']]);
const clock = timeline([[0, 13], [5, 18], [9.3, 21], [11.6, 39.2], [seconds, 47]]); // film seconds to recording seconds
export const at = (t, tall) => ({ cam: cams(tall)(t), cap: words(t), rec: clock(t), extra: panels(t, tall) });
for (const f of process.argv.slice(2).length ? process.argv.slice(2) : ['wide', 'tall']) await film({ name: `which-window-${f}`, seconds, ...FORMATS[f], scale: 2, css: TYPE(f === 'tall'), at, music: 'which' });
done();

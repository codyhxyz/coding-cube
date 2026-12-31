// "Which window?": six windows in a pile, then the same six with places.
import { film, done, track, captions, TYPE, FORMATS, END, pile, timeline } from './cube.mjs';
export const seconds = 17.5;
// 0 to 4.6 the pile; 4.6 to 5.6 it lays itself out flat; 5.9 to 7.4 it folds up.
const LAY = 4.6, FOLD = 5.9;
const flips = [[0, 0], [0.75, 3], [1.5, 1], [2.25, 2], [3.0, 5], [3.5, 0], [4.0, 3]]; // who comes to the front, and when. Never the tests.
const panels = (t, tall) => pile(t, { flips, lay: [LAY, 1.0], fold: [FOLD, 1.5], spread: tall ? 0.62 : 1.15 });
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

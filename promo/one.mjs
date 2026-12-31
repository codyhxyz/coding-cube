// "One agent": a single terminal, then the cube it belongs to, then where everything lives.
import { film, done, track, captions, TYPE, FORMATS, END, timeline } from './cube.mjs';
export const seconds = 21;
const cams = (tall) => track(tall ? [
  [0, { rx: 0, ry: 0, z: 1.62, x: 0, y: 110 }], [2.0, { rx: 0, ry: 0, z: 1.58, x: 0, y: 110 }],
  [4.0, { rx: -24, ry: 34, z: 1.06, x: 0, y: 95 }], [5.5, { rx: -22, ry: 42, z: 1.06, x: 0, y: 95 }],
  [6.5, { rx: -5, ry: 0, z: 1.42, x: 0, y: 95 }], [8.0, { rx: -5, ry: -3, z: 1.44, x: 0, y: 95 }],
  [9.0, { rx: -5, ry: -90, z: 1.42, x: 0, y: 95 }], [10.5, { rx: -5, ry: -93, z: 1.44, x: 0, y: 95 }],
  [11.5, { rx: -78, ry: 0, z: 1.40, x: 0, y: 95 }], [14.5, { rx: -80, ry: 2, z: 1.46, x: 0, y: 95 }],
  [16.5, { rx: -24, ry: 325, z: 1.02, x: 0, y: -60 }], [21, { rx: -21, ry: 338, z: 1.02, x: 0, y: -60 }],
] : [
  [0, { rx: 0, ry: 0, z: 2.3, x: 0, y: 420 }], [2.0, { rx: 0, ry: 0, z: 2.24, x: 0, y: 405 }],
  [4.0, { rx: -24, ry: 34, z: 0.98, x: 0, y: 70 }], [5.5, { rx: -22, ry: 42, z: 0.98, x: 0, y: 70 }],
  [6.5, { rx: -5, ry: 0, z: 1.14, x: 0, y: 95 }], [8.0, { rx: -5, ry: -3, z: 1.16, x: 0, y: 95 }],
  [9.0, { rx: -5, ry: -90, z: 1.14, x: 0, y: 95 }], [10.5, { rx: -5, ry: -93, z: 1.16, x: 0, y: 95 }],
  [11.5, { rx: -80, ry: 0, z: 1.18, x: 0, y: 95 }], [14.5, { rx: -80, ry: 2, z: 1.22, x: 0, y: 95 }],
  [16.5, { rx: -24, ry: 325, z: 0.86, x: 0, y: -90 }], [21, { rx: -21, ry: 338, z: 0.86, x: 0, y: -90 }],
]);
const words = captions([
  [0, 2.2, 'One agent.'], [2.8, 5.7, 'Now run four.'],
  [6.2, 8.2, 'Tables are in <b>front</b>.'], [8.7, 10.7, 'Links are on the <b>right</b>.'], [11.2, 14.7, 'Tests are on <b>top</b>.'],
  [16.2, 999, END, 'end'],
]);
const clock = timeline([[0, 9], [6, 16], [11.6, 21], [14, 39.2], [seconds, 47]]); // film seconds to recording seconds
export const at = (t, tall) => ({ cam: cams(tall)(t), cap: words(t), rec: clock(t) });
for (const f of process.argv.slice(2).length ? process.argv.slice(2) : ['wide', 'tall']) await film({ name: `one-agent-${f}`, seconds, ...FORMATS[f], scale: 2, css: TYPE(f === 'tall'), at, music: 'one' });
done();

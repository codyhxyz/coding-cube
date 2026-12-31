// The cube at different angles, in different moments of the same session. Real page, real output.
import { open, draw, done } from './cube.mjs';
const UI = `.masthead,.dock,.controls{display:flex!important}.dock{display:block!important}.viewport{inset:56px 0 0!important}`;
const S = [
  ['01-corner', { width: 1920, height: 1080 }, { rx: -24, ry: 34, z: 1.0, x: 0, y: 0 }, 22],
  ['02-tests-on-top', { width: 1920, height: 1080 }, { rx: -52, ry: -22, z: 1.0, x: 0, y: 0 }, 45],
  ['03-from-below', { width: 1920, height: 1080 }, { rx: 30, ry: 52, z: 1.0, x: 0, y: 0 }, 30],
  ['04-edge-close-up', { width: 1920, height: 1080 }, { rx: -10, ry: -46, z: 2.9, x: 60, y: 200 }, 19.5],
  ['05-one-face', { width: 1920, height: 1080 }, { rx: -6, ry: -100, z: 1.42, x: 0, y: 20 }, 19.0],
  ['06-in-the-app', { width: 1778, height: 1000 }, { rx: -20, ry: 28, z: 0.96, x: 0, y: 0 }, 21, UI],
  ['07-portrait', { width: 1080, height: 1350 }, { rx: -28, ry: -38, z: 1.22, x: 0, y: 0 }, 24],
  ['08-focused', { width: 1778, height: 1000 }, { rx: -8, ry: 0, z: 1.08, x: 0, y: -14 }, 22, UI, 0],
];
await Promise.all([0, 1, 2].map(async (w) => { for (const [i, [name, size, cam, T, css = '', focus]] of S.entries()) if (i % 3 === w) {
  const { b, p, feed } = await open({ ...size, scale: 2, css }); await feed(T);
  if (focus !== undefined) await p.evaluate((f) => { document.querySelector(`.panel[data-face="${f}"]`).classList.add('is-focused'); document.querySelectorAll('.port-button')[f].classList.add('is-active'); }, focus);
  await draw(p, cam); await p.waitForTimeout(250); await p.screenshot({ path: `${import.meta.dirname}/out/${name}.png` }); await b.close(); } })); done();

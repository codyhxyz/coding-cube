// The one-canvas engine against a stand-in for the browser: when it draws, what it reads and
// what it does when the GPU will not have it. What the pixels look like needs a real one.

import assert from 'node:assert/strict';

const frames = [];
let resized = () => {};
Object.assign(globalThis, {
  devicePixelRatio: 2,
  requestAnimationFrame: (callback) => frames.push(callback),
  cancelAnimationFrame: (id) => { frames[id - 1] = null; },
  matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }),
  ResizeObserver: class { constructor(callback) { resized = callback; } observe() {} },
  Path2D: class { constructor(d) { this.d = d; } addPath({ d }) { this.d = d; } },
  document: { createElement: () => brushCanvas() },
});
const nextFrame = () => { for (const callback of frames.splice(0)) callback?.(0); };

const inked = [];
function brushCanvas() {
  const context = {
    canvas: { width: 1, height: 1 },
    // Every character is as wide as it is in a terminal's font.
    measureText: (text) => ({
      width: (/[\u3000-\u9fff]/.test(text) ? 1.2 : 0.6) * Number.parseFloat(context.font.match(/([\d.]+)px/)[1]),
      fontBoundingBoxAscent: 11, fontBoundingBoxDescent: 3, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 3,
    }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    fillText: (text) => inked.push(text),
    fill: ({ d }) => inked.push(`shape ${d}`),
  };
  for (const name of ['setTransform', 'clearRect', 'save', 'translate', 'scale', 'beginPath', 'rect', 'clip', 'fillRect', 'restore', 'drawImage', 'stroke', 'strokeRect']) context[name] = () => {};
  return Object.assign(context.canvas, { getContext: () => context });
}

const { createCubeCanvas } = await import('../public/app/cube-canvas.js');
const { rowSource } = await import('../public/app/cells.js');
const { buildFacets } = await import('../public/app/facets.js');

function open({ texture = 16384, gl = true, onLost } = {}) {
  const log = { cleared: 0, uploads: [], heights: [] };
  const uniforms = ['matrix', 'size', 'opacity', 'radius', 'glass', 'shellColour', 'glassColour', 'ratio', 'pixels', 'atlas', 'origin'];
  const calls = {
    getParameter: () => texture,
    isContextLost: () => log.lost ?? false,
    getProgramParameter: () => uniforms.length,
    getActiveUniform: (program, i) => ({ name: uniforms[i] }),
    clear: () => { log.cleared += 1; },
    texImage2D: (...args) => log.heights.push(args[4]),
    bufferData: (target, data, usage, from, length) => length !== undefined && log.uploads.push(length / 3),
  };
  const context = new Proxy({}, { get: (_, name) => calls[name] ?? (/^[A-Z]/.test(name) ? name : () => ({})) });
  const listeners = {};
  const canvas = {
    clientWidth: 800, clientHeight: 600, width: 300, height: 150,
    getBoundingClientRect: () => ({ width: 800, height: 600 }),
    getContext: () => (gl ? context : null),
    addEventListener: (name, listener) => { listeners[name] = listener; },
  };
  const engine = createCubeCanvas({
    canvas,
    font: { family: 'monospace', size: 13, lineHeight: 1.15 },
    colours: { glass: '#070b12', cursor: '#64c7e8' },
    pose: () => ({ turn: [0, 0, 0, 1], scale: 1, cube: 400, more: false }),
    shell: () => [0, 0, 0],
    onLost,
  });
  engine?.setFacets(buildFacets(6));
  return { engine, log, canvas, listeners };
}

const glass = { x: 10, y: 10, width: 380, height: 380, radius: 4 };
const holding = (source) => ({ glass, grids: [{ source, x: 12, y: 12 }] });
const row = (text) => Array.from(text, (chars) => ({ chars, width: /[\u3000-\u9fff]/.test(chars) ? 2 : 1, fg: 1 }));

const checks = {
  'with no WebGL2 it says so and leaves the page to the caller'() {
    assert.equal(open({ gl: false }).engine, null);
  },
  'it needs no OffscreenCanvas'() {
    assert.equal(typeof OffscreenCanvas, 'undefined');
    assert.ok(open().engine);
  },
  'a new size is drawn before the browser can show the emptied canvas'() {
    const { log } = open();
    nextFrame();
    const before = log.cleared;
    resized();
    assert.equal(log.cleared, before + 1);
  },
  'a terminal that changes faces goes on being drawn'() {
    const { engine, log } = open();
    const [one, two] = [rowSource({ cols: 10, rows: 2 }), rowSource({ cols: 10, rows: 2 })];
    engine.setFace(0, holding(one));
    engine.setFace(1, holding(two));
    nextFrame();
    engine.setFace(0, holding(two));
    engine.setFace(1, holding(one));
    nextFrame();
    log.uploads.length = 0;
    two.setRow(0, row('hello'));
    nextFrame();
    assert.deepEqual(log.uploads, [5], 'the face in front should have read its new text');
  },
  'a screen in the middle of an update is not read'() {
    const { engine, log } = open();
    const source = rowSource({ cols: 10, rows: 2 });
    engine.setFace(0, holding(source));
    source.setRow(0, row('whole'));
    nextFrame();
    log.uploads.length = 0;
    source.held = true;
    source.setRow(0, row('ha'));
    nextFrame();
    assert.deepEqual(log.uploads, []);
    source.held = false;
    source.setRow(0, row('half'));
    nextFrame();
    assert.deepEqual(log.uploads, [4]);
  },
  'powerline shapes are drawn and not looked for in the font'() {
    const { engine } = open();
    const source = rowSource({ cols: 10, rows: 2 });
    engine.setFace(0, holding(source));
    source.setRow(0, row('\ue0b0a'));
    inked.length = 0;
    nextFrame();
    assert.equal(inked.length, 2);
    assert.match(inked[0], /^shape M0,0/);
  },
  'the atlas holds what is on show and not all that has been'() {
    const { engine, log } = open();
    const source = rowSource({ cols: 80, rows: 30 });
    engine.setFace(0, holding(source));
    for (let screen = 0; screen < 15; screen += 1) {
      for (let y = 0; y < 30; y += 1) {
        source.setRow(y, row(Array.from({ length: 40 }, (_, x) => String.fromCharCode(0x4e00 + screen * 1200 + y * 40 + x)).join('')));
      }
      nextFrame();
    }
    assert.ok(Math.max(...log.heights) <= 4096, `${Math.max(...log.heights)} rows of pixels for one screen of text`);
    source.read = () => {};
    source.onChange();
    nextFrame();
    const before = log.heights.length;
    source.read = (put) => { for (let i = 0; i < 1200; i += 1) put(i % 40, 0, String.fromCharCode(0x7e00 + i), 2, 1, 0, 0); };
    for (let i = 0; i < 20; i += 1) { source.onChange(); nextFrame(); }
    assert.ok(log.heights.length - before <= 4, 'a screen that fits is not drawn over and over');
  },
  'more characters than any atlas holds leaves some blank and stops nothing'() {
    const { engine, log } = open({ texture: 512 });
    const source = rowSource({ cols: 80, rows: 30 });
    engine.setFace(0, holding(source));
    source.read = (put) => {
      put(0, 0, 'a', 1, 1, 0, 0);
      for (let i = 0; i < 2000; i += 1) put(i % 80, 1, String.fromCharCode(0x4e00 + i), 2, 1, 0, 0);
    };
    const { error } = console;
    let said = 0;
    console.error = () => { said += 1; };
    source.onChange();
    try {
      nextFrame();
    } finally {
      console.error = error;
    }
    assert.ok(log.uploads.at(-1) > 100 && log.uploads.at(-1) < 2001);
    assert.equal(said, 1);
  },
  'losing the GPU is reported, and so is getting it back'() {
    const said = [];
    const { log, listeners } = open({ onLost: (lost) => said.push(lost) });
    log.lost = true;
    listeners.webglcontextlost({ preventDefault() {} });
    log.lost = false;
    listeners.webglcontextrestored();
    assert.deepEqual(said, [true, false]);
  },
};
let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  frames.length = 0;
  try {
    check();
  } catch (error) {
    failed += 1;
    console.error(`engine canvas: ${name}\n`, error);
  }
}
if (failed) process.exit(1);
console.log('engine canvas: ok');

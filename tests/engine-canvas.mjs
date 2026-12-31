// The text canvas, and the terminals that share a face with it, against a stand-in for the
// browser: when it draws, what it reads, which terminals are open, and what is left when the
// GPU will not have it. What the pixels look like needs a real one.

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import xterm from '@xterm/xterm';

const frames = [];
let newRatio;
Object.assign(globalThis, {
  devicePixelRatio: 2,
  requestAnimationFrame() {},
  matchMedia: () => ({ addEventListener: (name, listener) => { newRatio = listener; }, removeEventListener() {} }),
  ResizeObserver: class { constructor(callback) { this.callback = callback; } observe() { frames.push(this.callback); } unobserve() {} },
  Path2D: class { constructor(d) { this.d = d; } addPath({ d }) { this.d = d; } },
  document: { createElement: () => brushCanvas() },
});
const nextFrame = () => { for (const callback of frames.splice(0)) callback(); };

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
  for (const name of ['setTransform', 'clearRect', 'save', 'translate', 'scale', 'beginPath', 'rect', 'clip', 'fillRect', 'restore', 'drawImage', 'stroke', 'strokeRect', 'moveTo', 'lineTo', 'bezierCurveTo']) context[name] = () => {};
  return Object.assign(context.canvas, { getContext: () => context });
}

const { createCubeCanvas } = await import('../public/app/cube-canvas.js');
const { buildFacets } = await import('../public/app/facets.js');

// A terminal that is told what is on it.
function rowSource({ cols, rows }) {
  const lines = Array.from({ length: rows }, () => []);
  return {
    cols,
    rows,
    background: 0,
    onChange: () => {},
    setRow(y, cells) {
      lines[y] = cells;
      this.onChange();
    },
    read(put) {
      lines.forEach((cells, y) => {
        let x = 0;
        for (const { chars, width, fg } of cells) {
          put(x, y, chars, width, fg, 0, 0);
          x += width;
        }
      });
    },
    cursor: () => null,
  };
}

function fakeCanvas({ texture = 16384, gl = true } = {}) {
  const log = { cleared: 0, uploads: [], heights: [], drawn: [] };
  const uniforms = ['matrix', 'size', 'glass', 'ratio', 'pixels', 'atlas', 'origin', 'corners', 'outline[0]'];
  const calls = {
    getParameter: () => texture,
    isContextLost: () => log.lost ?? false,
    getProgramParameter: () => uniforms.length,
    getActiveUniform: (program, i) => ({ name: uniforms[i] }),
    clear: () => { log.cleared += 1; log.drawn.length = 0; },
    blendFunc: (from) => { log.blend = from; },
    drawArraysInstanced: () => log.drawn.push(log.blend === 'ZERO' ? 'cut' : 'text'),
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
    setAttribute() {}, remove() {}, style: {},
  };
  return { canvas, log, listeners };
}

function open({ onLost, turn = [0, 0, 0, 1], ...options } = {}) {
  const { canvas, log, listeners } = fakeCanvas(options);
  const engine = createCubeCanvas({
    canvas,
    font: { family: 'monospace', size: 13, lineHeight: 1.15 },
    cursor: '#64c7e8',
    pose: () => ({ turn, scale: 1, cube: 400, middle: 300, vanishing: 295, perspective: 3400 }),
    onLost,
  });
  engine?.setFacets(buildFacets(6));
  return { engine, log, canvas, listeners };
}

const glass = { x: 10, y: 10, width: 380, height: 380 };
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
  'a frame is drawn once, however much changed in it'() {
    const { engine, log } = open();
    nextFrame();
    const before = log.cleared;
    for (let i = 0; i < 5; i += 1) engine.draw();
    nextFrame();
    nextFrame();
    assert.equal(log.cleared, before + 1);
  },
  'a new size is drawn before the browser can show the emptied canvas'() {
    const { engine, log } = open();
    nextFrame();
    const before = log.cleared;
    engine.resize();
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
    source.setRow(0, row('\ue0b0\ue0bfa'));
    inked.length = 0;
    nextFrame();
    assert.equal(inked.length, 2, 'one is an outline, one is a shape and one is a letter');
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
  'text that only moves keeps what it shows until its program is done'() {
    const { engine, log } = open();
    const source = rowSource({ cols: 10, rows: 2 });
    engine.setFace(0, holding(source));
    source.setRow(0, row('whole'));
    nextFrame();
    log.uploads.length = 0;
    source.held = true;
    source.setRow(0, []);
    engine.setFace(0, { glass, grids: [{ source, x: 20, y: 20 }] });
    nextFrame();
    assert.deepEqual(log.uploads, []);
  },
  'text on the next face does not cover the outline of the one in use'() {
    const { engine, log } = open({ turn: [Math.sin(0.3), 0, 0, Math.cos(0.3)] }); // the front and a cap
    const source = rowSource({ cols: 10, rows: 2 });
    source.setRow(0, row('hello'));
    engine.setFace(0, { glass, reach: 5, grids: [] });
    engine.setFace(4, holding(source));
    engine.setFace(5, holding(source));
    nextFrame();
    assert.deepEqual(log.drawn, ['text', 'cut']);
  },
  'another screen has other pixels'() {
    const { engine, log, canvas } = open();
    const source = rowSource({ cols: 10, rows: 2 });
    engine.setFace(0, holding(source));
    source.setRow(0, row('hello'));
    nextFrame();
    log.uploads.length = 0;
    globalThis.devicePixelRatio = 1;
    try {
      newRatio();
      assert.deepEqual([canvas.width, log.uploads], [800, [5]]);
    } finally {
      globalThis.devicePixelRatio = 2;
    }
  },
  'a canvas that has lost the GPU is out of the way until it has it back'() {
    const said = [];
    const { engine, log, canvas, listeners } = open({ onLost: (lost) => said.push(lost) });
    const source = rowSource({ cols: 10, rows: 2 });
    engine.setFace(0, holding(source));
    source.setRow(0, row('hello'));
    nextFrame();
    let asked = false;
    log.lost = true;
    listeners.webglcontextlost({ preventDefault() { asked = true; } });
    assert.ok(asked, 'or the browser never gives it back');
    assert.equal(canvas.hidden, true);
    canvas.width = 0;
    engine.resize();
    assert.equal(canvas.width, 0, 'sizing it would paint it white');
    log.lost = false;
    log.uploads.length = 0;
    listeners.webglcontextrestored();
    assert.deepEqual([canvas.hidden, canvas.width, log.uploads], [false, 1600, [5]]);
    assert.deepEqual(said, [true, false]);
  },
};

// ---- The terminals ----

// The real Terminal, with a page to open it in that only remembers that it was asked to.
class Terminal extends xterm.Terminal {
  open(host) {
    this.opened = { host, querySelectorAll: () => [] };
    const dimensions = { css: { cell: { width: 8, height: 16 } } };
    this._core._renderService = new Proxy({}, { get: (_, name) => (name === 'dimensions' ? dimensions : () => {}) });
  }
  get element() { return this.opened; }
  focus() { this.focused = true; }
  blur() { this.focused = false; }
  get onRender() { return (callback) => { this.rendered = callback; return { dispose() {} }; }; }
}
const webgl = [];
const vendor = {
  '/vendor/xterm.mjs': { Terminal },
  '/vendor/addon-attach.mjs': { AttachAddon: class { activate() {} dispose() {} } },
  '/vendor/addon-webgl.mjs': { WebglAddon: class { constructor() { webgl.push(this); } activate() {} onContextLoss() {} dispose() { this.gone = true; } } },
};
globalThis.vendor = vendor;
registerHooks({
  resolve: (specifier, context, next) => (vendor[specifier] ? { url: `vendor:${specifier}`, shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url.startsWith('vendor:')
    ? { format: 'module', shortCircuit: true, source: Object.keys(vendor[url.slice(7)]).map((name) => `export const ${name} = globalThis.vendor['${url.slice(7)}'].${name};`).join('') }
    : next(url, context)),
});

async function page(options) {
  const { canvas, log, listeners } = fakeCanvas(options);
  const classes = new Set();
  const element = () => ({ addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 56, right: 800, bottom: 600, width: 800, height: 544 }) });
  const viewport = element();
  const rig = {
    ...element(), parentElement: viewport, after() {},
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
    style: { getPropertyValue: (name) => (name === '--face-opacity' ? opacity : '') },
  };
  let opacity = '';
  let moved;
  const hosts = Array.from({ length: 10 }, () => ({ ...element(), parentElement: {} }));
  let made = 0;
  Object.assign(document, {
    hidden: false,
    hasFocus: () => true,
    createElement: () => (made++ ? brushCanvas() : canvas),
    getElementById: (id) => (id === 'rig' ? rig : hosts[id.split('-')[1]]),
  });
  Object.assign(globalThis, {
    innerWidth: 800, innerHeight: 600,
    MutationObserver: class { constructor(callback) { moved = callback; } observe() {} },
    WebSocket: { OPEN: 1 },
    location: new URL('http://127.0.0.1:8064/'),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    getComputedStyle: () => new Proxy({ perspective: '3400px', perspectiveOrigin: '400px 266px', width: '400px', height: '400px', gridTemplateRows: '36px 300px' }, { get: (style, name) => style[name] ?? '8px' }),
  });
  const { TerminalFleet } = await import('../public/app/terminals.js');
  const sockets = [];
  const transport = {
    encodeResize: (cols, rows) => `${cols}x${rows}`,
    openTerminal(face) {
      const on = {};
      const socket = { face, readyState: 1, sent: [], send: (data) => socket.sent.push(data), close: () => { socket.closed = true; on.close({ code: 1000 }); }, addEventListener: (name, listener) => { on[name] = listener; }, on };
      sockets.push(socket);
      return socket;
    },
  };
  const fleet = new TerminalFleet({ transport });
  fleet.start();
  webgl.length = 0;
  const opened = () => [...fleet.entries.values()].filter((entry) => entry.term.opened).map((entry) => entry.facet.face);
  const typed = async (face) => {
    const { term } = fleet.entries.get(face);
    term.input('hi');
    await new Promise((done) => term.write('', done));
    return term.buffer.active.getLine(term.buffer.active.cursorY).translateToString(true);
  };
  const seeThrough = (value) => {
    opacity = value;
    moved();
  };
  return { fleet, log, listeners, classes, opened, sockets, typed, seeThrough };
}

Object.assign(checks, {
  async 'only the face in use is a real terminal, from the moment it is asked for'() {
    const { fleet, opened, classes, typed } = await page();
    assert.deepEqual(opened(), []);
    assert.ok(classes.has('is-painted'));
    fleet.focus(2);
    const { term, inUse } = fleet.entries.get(2);
    assert.ok(term.opened && term.focused, 'the keyboard goes to it inside the click, or a phone shows none');
    assert.equal(inUse, false, 'the canvas keeps its text until xterm has drawn it');
    term.rendered();
    assert.equal(fleet.entries.get(2).inUse, true);
    assert.match(await typed(2), /hi$/);
    fleet.focus(0);
    assert.equal(fleet.entries.get(2).inUse, false, 'and has it back when another face is used');
    assert.equal(term.focused, false);
    assert.equal(webgl.filter((addon) => !addon.gone).length, 1, 'one WebGL context for the face in use');
    fleet.blur();
    assert.equal(webgl.filter((addon) => !addon.gone).length, 0);
  },
  async 'with no WebGL2 every face is a real terminal, and nothing is said about it'() {
    const said = [];
    const saved = { ...console };
    for (const level of ['error', 'warn']) console[level] = (...words) => said.push(words);
    try {
      const { fleet, opened, classes, typed } = await page({ gl: false });
      assert.deepEqual(opened(), [0, 1, 2, 3, 4, 5]);
      assert.equal(classes.has('is-painted'), false, 'the class that hides them is off');
      fleet.focus(3);
      assert.equal(fleet.entries.get(3).term.focused, true);
      assert.equal(webgl.length, 0);
      assert.deepEqual([fleet.entries.get(3).term.cols, fleet.entries.get(3).term.rows], [48, 25], 'as many cells as its own renderer has room for');
      assert.match(await typed(3), /hi$/);
      fleet.rebuild();
      assert.deepEqual(opened(), [0, 1, 2, 3, 4, 5]);
    } finally {
      Object.assign(console, saved);
    }
    assert.deepEqual(said, []);
  },
  async 'a GPU that goes away leaves real terminals until it is back'() {
    const { log, listeners, opened, classes } = await page();
    log.lost = true;
    listeners.webglcontextlost({ preventDefault() {} });
    assert.deepEqual([opened().length, classes.has('is-painted')], [6, false]);
    log.lost = false;
    listeners.webglcontextrestored();
    assert.ok(classes.has('is-painted'));
  },
  async 'faces that can be seen through are real terminals, which lie between the others'() {
    const { fleet, classes, opened, seeThrough } = await page();
    seeThrough('0.5');
    assert.deepEqual([opened().length, classes.has('is-painted')], [6, false]);
    for (const { term } of fleet.entries.values()) term.rendered();
    assert.ok([...fleet.entries.values()].every((entry) => entry.inUse), 'and the canvas has none of them');
    fleet.focus(1);
    seeThrough('1');
    assert.ok(classes.has('is-painted'));
    assert.deepEqual([...fleet.entries.values()].filter((entry) => entry.inUse).map((entry) => entry.facet.face), [1]);
  },
  async 'a new set of faces is attached as the old one was'() {
    const { fleet, sockets } = await page();
    fleet.attach();
    for (const socket of sockets) socket.on.open();
    assert.equal(fleet.openCount, 6);
    fleet.rebuild();
    assert.ok(sockets.slice(0, 6).every((socket) => socket.closed));
    assert.deepEqual(sockets.slice(6).map((socket) => socket.face), [0, 1, 2, 3, 4, 5]);
    assert.equal(fleet.entries.get(0).failures, 0, 'closing the old ones was not a failure to retry');
    assert.equal(fleet.openCount, 0);
  },
});

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  frames.length = 0;
  try {
    await check();
  } catch (error) {
    failed += 1;
    console.error(`engine canvas: ${name}\n`, error);
  }
}
if (!failed) console.log('engine canvas: ok');
process.exit(failed ? 1 : 0); // retry and focus timers are still running

// The parts of the one-canvas engine that are arithmetic: how the cube turns, where the
// faces land, and what a terminal's cells become.

import assert from 'node:assert/strict';
import xterm from '@xterm/xterm';
import { CURSOR, STYLE, pack, palette, rowSource, xtermSource } from '../public/app/cells.js';
import { buildFacets, capClipPath, capPadding, capSize, drumScale, frontFace } from '../public/app/facets.js';
import { createOrientation, DRIFT, fromView, levelled, rotate, toView, turn } from '../public/app/orientation.js';
import { facetDepth, faceMatrix, isFacing, PERSPECTIVE, placeFaces } from '../public/app/prism.js';

const near = (actual, expected, message, tolerance = 1e-6) => {
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < tolerance, `${message}: ${actual} is not ${expected}`));
};

checkDragging();
checkThrow();
checkSettling();
checkFaces();
await checkCells();
checkRows();
console.log('engine: ok');

function checkDragging() {
  // Wherever the cube has been turned to, dragging right carries the front to the right.
  for (const view of [{ x: 0, y: 0 }, { x: 180, y: 0 }, { x: 135, y: 70 }, { x: -170, y: 200 }]) {
    const cube = createOrientation({ view });
    const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
    const front = rotate(inverse(cube.shown.turn), [0, 0, 1]);
    cube.grab(0, 0, 0);
    cube.drag(50, 0, 10);
    near(rotate(cube.shown.turn, front), [0, 0, 1], 'input alone must not move what is on show');
    cube.step(16);
    assert.ok(rotate(cube.shown.turn, front)[0] > 0.2, `a drag right goes right from ${JSON.stringify(view)}`);
    cube.drag(50, 50, 20);
    cube.step(32);
    assert.ok(rotate(cube.shown.turn, front)[1] > 0.2, `a drag down goes down from ${JSON.stringify(view)}`);
  }
}

function checkThrow() {
  const throwAt = (moves, release) => {
    const cube = createOrientation({ view: { x: 0, y: 0 } });
    cube.grab(0, 0, 0);
    for (const [x, time] of moves) cube.drag(x, 0, time);
    cube.release(release);
    cube.step(1000);
    const before = cube.shown.turn;
    cube.step(1100);
    const { turn: after } = cube.shown;
    const dot = Math.abs(before.reduce((sum, value, i) => sum + value * after[i], 0));
    return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI / 0.1;
  };
  const steady = Array.from({ length: 20 }, (_, i) => [(i + 1) * 4, (i + 1) * 8]);
  const speed = throwAt(steady, 160);
  assert.ok(speed > 110 && speed < 145, `500 pixels a second throws at about 140 degrees a second, not ${speed}`);
  // One doubled event at the end used to decide everything.
  const jittery = throwAt([...steady, [81, 160.2]], 161);
  assert.ok(Math.abs(jittery - speed) < 8, `one late event must not change the throw: ${jittery} against ${speed}`);
  assert.equal(throwAt(steady, 400), 0, 'a hand that stops first puts the cube down');
  assert.ok(throwAt([[4000, 16]], 17) <= 540, 'a throw has a top speed');
  assert.ok(throwAt([[40, 90], [80, 180]], 185) > 60, 'a flick on a page that hears from the hand every 90ms is still a flick');

  const put = createOrientation();
  put.grab(0, 0, 0);
  put.drag(20, 0, 8);
  put.stop();
  put.step(9);
  const held = put.shown.turn;
  put.drag(200, 0, 16);
  put.release(17);
  assert.equal(put.step(18), false);
  assert.deepEqual(put.shown.turn, held, 'after stop() the hand has let go');
}

function checkSettling() {
  const cube = createOrientation({ settleSeconds: 10 });
  cube.spin(0, 540);
  let now = 0;
  while (cube.step(now)) now += 16;
  assert.ok(now > 9000 && now < 11000, `a full throw settles in about ten seconds, not ${now}ms`);

  const again = createOrientation({ view: { x: 0, y: 0 } });
  for (let time = 0; time <= 1000; time += 20) {
    again.spin(0, 30);
    again.step(time);
  }
  assert.ok(toView(again.shown.turn).y > 25, 'a cube spun again before every frame still turns');
  const weightless = createOrientation({ settleSeconds: 0 });
  weightless.spin(0, 30);
  assert.equal(weightless.step(0), false, 'with no momentum a push goes nowhere');
  assert.ok(weightless.shown.turn.every(Number.isFinite));

  let started = now;
  cube.spin(6, 0, DRIFT);
  while (cube.step(now)) now += 16;
  assert.ok(now - started > 9000 && now - started < 11000, `the fastest drift settles in about ten seconds, not ${now - started}ms`);
  cube.nudge(100, 0);
  assert.ok(cube.coasting, 'a passing pointer sets a still cube drifting');
  cube.spin(0, 300);
  cube.step(now);
  cube.nudge(-100, 0);
  cube.step(now + 100);
  const [, moved] = rotate(cube.shown.turn, [0, 0, 1]);
  cube.paused = true;
  assert.equal(cube.step(now + 200), false, 'a paused cube asks for no more frames');
  assert.equal(rotate(cube.shown.turn, [0, 0, 1])[1], moved, 'and stays where it was');
  cube.paused = false;
  now += 300;

  cube.lookAt({ x: 0, y: -90 });
  cube.approach(1, 0.5);
  while (cube.step(now)) now += 16;
  near(rotate(cube.shown.turn, [1, 0, 0]), [0, 0, 1], 'a view is reached exactly');
  assert.deepEqual([cube.shown.near, cube.shown.push], [1, 0.5]);
  assert.equal(cube.step(now + 16), false, 'a cube at rest asks for no more frames');

  // However far it has been wound, it goes to a view the short way: 110 degrees here, not 250.
  const wound = createOrientation({ view: { x: 0, y: 700 } });
  wound.lookAt({ x: 0, y: -130 });
  let [travelled, previous] = [0, wound.shown.turn];
  for (let time = 0, more = true; more; time += 16) {
    more = wound.step(time);
    const dot = previous.reduce((sum, value, i) => sum + value * wound.shown.turn[i], 0);
    travelled += (2 * Math.acos(Math.min(1, Math.abs(dot))) * 180) / Math.PI;
    previous = wound.shown.turn;
  }
  assert.ok(Math.abs(travelled - 110) < 0.5, `the short way is 110 degrees, not ${travelled}`);

  // Tilted: levelling removes the roll and keeps the same face in front.
  const rolled = createOrientation({ view: { x: -20, y: 30 } });
  const tilted = turn([0, 0, 1], 140);
  near(rotate(levelled(tilted), [0, -1, 0]), [0, -1, 0], 'levelling puts the top back on top');
  for (const view of [{ x: -22, y: 34 }, { x: 60, y: -120 }, { x: -90, y: 40 }]) {
    near(Object.values(toView(fromView(view))), Object.values(view), 'a view survives there and back');
  }
  near(levelled(fromView({ x: -20, y: 30 })), rolled.shown.turn, 'a level view is left alone');
  near(levelled(fromView({ x: 90, y: 0 })), fromView({ x: 90, y: 0 }), 'a cap seen square on has no roll to remove');
}

function checkFaces() {
  const canvas = { width: 1200, height: 900 };
  for (const count of [6, 7, 8, 9, 10]) {
    const facets = buildFacets(count);
    const places = placeFaces(facets);
    const cube = 500;
    for (const [index, facet] of facets.entries()) {
      const place = places[index];
      const q = fromView(facet.view);
      assert.equal(frontFace(q, facets), facet.face, `${facet.name} is in front of its own view at ${count}`);
      const facing = places.filter((each) => isFacing(faceMatrix(each, { turn: q, scale: 1, cube }, canvas)));
      assert.ok(facing.includes(place), `${facet.name} faces a viewer looking at it`);

      const [size, cap] = [capSize(count), capClipPath(count, facet.angle)];
      if (facet.cap && size) {
        assert.ok(Math.abs(place.size - Number(size.match(/\* ([\d.]+)/)[1])) < 1e-3, 'caps are as wide as facets.js says');
        const corners = [...cap.matchAll(/([\d.]+)% ([\d.]+)%/g)].map(([, x, y]) => [x / 100 - 0.5, y / 100 - 0.5]);
        near(place.outline.flat(), corners.flat(), 'caps are cut as facets.js says', 1e-3);
        // A face in use is drawn at full size, so a cap may not hold more than a side does.
        const inside = place.size - 2 * Number(capPadding(count).match(/\* ([\d.]+)/)[1]);
        assert.ok(inside <= 1.0002 && inside > 0.98, `a cap holds one cube's width at ${count} faces, not ${inside}`);
      }
    }
    // Neighbouring sides share an edge: no gap for the background to show through.
    const sides = facets.map((facet, i) => ({ facet, place: places[i] })).filter(({ facet }) => !facet.cap).sort((a, b) => a.facet.ring - b.facet.ring);
    const edge = ({ centre, right }, x) => centre.map((value, i) => value + right[i] * x);
    near(edge(sides[0].place, 0.5), edge(sides[1].place, -0.5), 'sides meet');
  }

  // Pushed back by its own depth, a face lies in the screen: one CSS pixel is one pixel.
  for (const count of [6, 7, 10]) {
    const facets = buildFacets(count);
    for (const [index, place] of placeFaces(facets).entries()) {
      const flat = faceMatrix(place, { turn: fromView(facets[index].view), push: 500 * facetDepth(facets[index], count), cube: 500 }, canvas);
      near([flat[0], flat[5], flat[3], flat[7], flat[15]], [(1000 * place.size) / 1200, (-1000 * place.size) / 900, 0, 0, 1], 'any face in use is drawn 1:1');
    }
  }
  const [front] = placeFaces(buildFacets(6));
  const m = faceMatrix(front, { turn: fromView({ x: 0, y: 0 }), scale: 1, push: 250, cube: 500 }, canvas);
  near([m[0], m[5], m[12], m[13], m[15]], [1000 / 1200, -1000 / 900, 0, 0, 1], 'a focused face is drawn 1:1');
  const close = faceMatrix(front, { turn: fromView({ x: 0, y: 0 }), scale: 1, cube: 500 }, canvas);
  assert.ok(Math.abs(close[0] / close[15] - (1000 / 1200) * (PERSPECTIVE / (PERSPECTIVE - 250))) < 1e-9, 'nearer is bigger, as CSS perspective has it');
  assert.ok(drumScale(6) === 1);
}

async function checkCells() {
  const theme = Object.fromEntries(['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
    .flatMap((name, i) => [[name, `#0000${10 + i}`], [`bright${name[0].toUpperCase()}${name.slice(1)}`, `#0000${20 + i}`]]));
  Object.assign(theme, { foreground: '#ffeedd', background: '#01020300', cursor: '#040506' });
  const colours = palette(theme);
  assert.equal(colours.length, 256);
  assert.equal(colours[196], pack(0xff0000));
  assert.equal(colours[255], pack(0xeeeeee));

  const term = new xterm.Terminal({ allowProposedApi: true, cols: 20, rows: 4 });
  const source = xtermSource(term, theme);
  let changes = 0;
  source.onChange = () => { changes += 1; };
  await new Promise((done) => term.write('A\x1b[1;31mB\x1b[0m日\x1b[7mC\x1b[0m\x1b[38;2;1;2;3me\u0301\x1b[0m\r\n\x1b[4;2m \x1b[0m\x1b[48;5;196m \x1b[0m\x1b[8mx', done));
  assert.ok(changes > 0, 'writing to a terminal says so');
  const cells = [];
  source.read((...cell) => cells.push(cell));
  const white = pack(0xffeedd);
  assert.deepEqual(cells, [
    [0, 0, 'A', 1, white, 0, 0],
    [1, 0, 'B', 1, colours[9], 0, STYLE.BOLD],
    [2, 0, '日', 2, white, 0, 0],
    [4, 0, 'C', 1, pack(0x010203), white, 0],
    [5, 0, 'e\u0301', 1, pack(0x010203), 0, 0],
    [0, 1, ' ', 1, white, 0, STYLE.UNDERLINE | STYLE.DIM],
    [1, 1, ' ', 1, white, pack(0xff0000), 0],
  ]);
  assert.deepEqual(source.cursor(), { x: 3, y: 1, shape: CURSOR.OUTLINE });
  await new Promise((done) => term.write('\x1b[?25l', done));
  assert.equal(source.cursor(), null, 'a hidden cursor is hidden');
  await new Promise((done) => term.write('\x1bc', done));
  assert.ok(source.cursor(), 'a reset terminal shows its cursor again');
  const write = (text) => new Promise((done) => term.write(text, done));
  const first = () => {
    let found;
    source.read((x, y, chars, width, fg, bg) => { found ??= [fg, bg]; });
    return found;
  };
  await write('\x1bc\x1b[1;7;31mX');
  assert.deepEqual(first(), [pack(0x010203), colours[1]], 'bold does not brighten what inverse video made the background');
  await write('\x1bc\x1b[1;7;31;42mX');
  assert.deepEqual(first(), [colours[10], colours[1]], 'and does brighten what it made the text');

  await write('\x1bc\x1b[?25l');
  const late = xtermSource(term, theme);
  assert.equal(late.cursor(), null, 'a cursor hidden before anybody looked is hidden');
  await write('\x1b[!p');
  assert.ok(late.cursor(), 'a soft reset shows it');
  late.dispose();

  // Synchronized output: nothing is shown until the program says it is done, or a second on.
  assert.equal(source.held, false);
  await write('\x1b[?2026hhalf a screen');
  assert.equal(source.held, true, 'an update in progress is held back');
  await write('\x1b[?2026l');
  assert.equal(source.held, false);
  await write('\x1b[?2026h');
  changes = 0;
  await new Promise((done) => setTimeout(done, 1100));
  assert.equal(source.held, false, 'an update that never ends is shown anyway');
  assert.ok(changes > 0);

  const replies = [];
  term.onData((data) => replies.push(data));
  await write('\x1b]10;?\x07\x1b]11;?\x1b\\\x1b]4;1;?;300;?\x07\x1b]11;#ffffff\x07');
  assert.deepEqual(replies, [
    '\x1b]10;rgb:ffff/eeee/dddd\x1b\\', '\x1b]11;rgb:0101/0202/0303\x1b\\', '\x1b]4;1;rgb:0000/0000/1111\x1b\\',
  ], 'a program asking what colours it is on is told');
  source.dispose();
  term.dispose();
}

function checkRows() {
  const source = rowSource({ cols: 10, rows: 2 });
  let changes = 0;
  source.onChange = () => { changes += 1; };
  source.setRow(1, [{ chars: '日', width: 2, fg: 7 }, { chars: 'a', fg: 7, bg: 9 }]);
  const cells = [];
  source.read((...cell) => cells.push(cell));
  assert.deepEqual(cells, [[0, 1, '日', 2, 7, 0, 0], [2, 1, 'a', 1, 7, 9, 0]]);
  assert.equal(changes, 1);
  assert.throws(() => source.setRow(2, []), RangeError);
}

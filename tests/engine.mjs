// The parts of the text canvas that are arithmetic: where the faces land, and what a
// terminal's cells become.

import assert from 'node:assert/strict';
import xterm from '@xterm/xterm';
import { STYLE, pack, palette, xtermSource } from '../public/app/cells.js';
import { buildFacets, capClipPath, capSize, drumScale, frontFace } from '../public/app/facets.js';
import { faceMatrix, fromView, isFacing, placeFaces, rotate } from '../public/app/prism.js';

const near = (actual, expected, message, tolerance = 1e-6) => {
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < tolerance, `${message}: ${actual} is not ${expected}`));
};

checkFaces();
await checkCells();
console.log('engine: ok');

function checkFaces() {
  const canvas = { width: 1200, height: 900, middle: 478, vanishing: 470, perspective: 3400 };
  const cube = 500;
  for (const count of [6, 7, 8, 9, 10]) {
    const facets = buildFacets(count);
    const places = placeFaces(facets);
    for (const [index, facet] of facets.entries()) {
      const place = places[index];
      const q = fromView(facet.view);
      const facing = places.filter((each) => isFacing(faceMatrix(each, { turn: q, cube }, canvas)));
      assert.ok(facing.includes(place), `${facet.name} faces a viewer looking at it`);
      const towards = (each) => rotate(q, each.centre)[2] / Math.hypot(...each.centre);
      assert.equal(places.reduce((best, each) => (towards(each) > towards(best) ? each : best)).face, frontFace(facet.view, facets), 'both ways of finding the front agree');

      const [size, cap] = [capSize(count), capClipPath(count, facet.angle)];
      if (facet.cap && size) {
        assert.ok(Math.abs(place.size - Number(size.match(/\* ([\d.]+)/)[1])) < 1e-3, 'caps are as wide as facets.js says');
        const corners = [...cap.matchAll(/([\d.]+)% ([\d.]+)%/g)].map(([, x, y]) => [x / 100 - 0.5, y / 100 - 0.5]);
        near(place.outline.flat(), corners.flat(), 'caps are cut as facets.js says', 1e-3);
      }
    }
    // Neighbouring sides share an edge.
    const sides = facets.map((facet, i) => ({ facet, place: places[i] })).filter(({ facet }) => !facet.cap).sort((a, b) => a.facet.ring - b.facet.ring);
    const edge = ({ centre, right }, x) => centre.map((value, i) => value + right[i] * x);
    near(edge(sides[0].place, 0.5), edge(sides[1].place, -0.5), 'sides meet');
  }

  // Where CSS would put the corner of the front face: turned, scaled, then drawn P / (P - z)
  // as far from the perspective-origin as it was laid out.
  const view = { x: -22, y: 34 };
  const [front] = placeFaces(buildFacets(6));
  const m = faceMatrix(front, { turn: fromView(view), cube }, canvas);
  const at = (column) => m[column] * 0.5 + m[4 + column] * -0.5 + m[12 + column];
  const [rx, ry] = [view.x, view.y].map((degrees) => (degrees * Math.PI) / 180);
  const [x, z] = [250 * Math.cos(ry) + 250 * Math.sin(ry), -250 * Math.sin(ry) + 250 * Math.cos(ry)];
  const [y, depth] = [-250 * Math.cos(rx) - z * Math.sin(rx), -250 * Math.sin(rx) + z * Math.cos(rx)];
  const nearer = 3400 / (3400 - depth);
  near(
    [((at(0) / at(3) + 1) / 2) * 1200, ((1 - at(1) / at(3)) / 2) * 900],
    [600 + x * nearer, 470 + (478 + y - 470) * nearer],
    'a corner lands where CSS puts it',
  );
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
  assert.equal(source.cursor(), null, 'a terminal nobody has used shows no cursor');
  term._core.coreService.isCursorInitialized = true;
  assert.deepEqual(source.cursor(), { x: 3, y: 1 });
  await new Promise((done) => term.write('\x1b[?25l', done));
  assert.equal(source.cursor(), null, 'a hidden cursor is hidden');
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
  await write('\x1b[?2026h');
  assert.equal(source.held, true, 'and is no reason to show the next one half drawn');
  await write('\x1b[?2026l');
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

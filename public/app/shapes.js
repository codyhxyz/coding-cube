// The characters that are pictures and have to meet their neighbours: box drawing, blocks and
// powerline. Fonts disagree about them or do not have them, so xterm draws its own, and these
// are the same ones (CustomGlyphs.ts in its WebGL addon, MIT), or a frame would change weight
// whenever a face is picked up.

export const isShape = (chars) => /^[\u2500-\u259f\ue0a0-\ue0a2\ue0b0-\ue0bf]/.test(chars);

// U+2500 to U+254F and U+2574 to U+257F: the arms that are light, then the ones that are
// heavy. Left is 1, up 2, right 4 and down 8. Dashed ones are left out.
const ARMS = '5005a00a0000000000000000c084480c908118096024420630211203e0a4c2684a862c0eb0a192381a83290bd0c1948558491c0d7061342552431607f0e1b4a5d2785ac396693c872d4b1e0f00000000102040800102040814284182';
const ENDS = { 1: [0, 0.5], 2: [0.5, 0], 4: [1, 0.5], 8: [0.5, 1] };
// U+2550 to U+256C, as lines through points: 5 is the middle, and - and + are either side.
const DOUBLES = '0-1- 0+1+,-0-1 +0+1,515-1- 5+1+,-1-515 +5+1,1----1 1++++1,0-5-51 0+5+,+1+505 -5-1,0+-+-1 0-+-+1,505+1+ 5-1-,15-5-0 +5+0,1-+-+0 1+-+-0,0+5+50 0-5-,05+5+0 -5-0,0----0 0++++0,5051 5-1- 5+1+,-0-1 +0+1 +515,-0-1 1++++1 1-+-+0,5051 0-5- 0+5+,05-5 -0-1 +0+1,+0+1 0+-+-1 0----0,0-1- 0+1+ 5+51,0515 -5-1 +5+1,0-1- 0+-+-1 1++++1,505- 0-1- 0+1+,0515 -5-0 +5+0,0+1+ 0----0 1-+-+0,5051 0-1- 0+1+,0515 -0-1 +0+1,0+-+-1 1++++1 0----0 1-+-+0'.split(',');
const DASHES = { 4: 3, 8: 4, 76: 2 }; // from U+2500: how many, of four that go light, heavy, then the same upright
const SHADES = [['1000', '0000', '0010', '0000'], ['10', '00', '01', '00'], ['01', '11', '10', '11']];
const QUARTERS = [4, 8, 1, 13, 9, 7, 11, 2, 6, 14]; // U+2596: top left 1, top right 2, bottom left 4, bottom right 8

const GIT = [
  'M.3,1 L.03,1 L.03,.88 C.03,.82,.06,.78,.11,.73 C.15,.7,.2,.68,.28,.65 L.43,.6 C.49,.58,.53,.56,.56,.53 C.59,.5,.6,.47,.6,.43 L.6,.27 L.4,.27 L.69,.1 L.98,.27 L.78,.27 L.78,.46 C.78,.52,.76,.56,.72,.61 C.68,.66,.63,.67,.56,.7 L.48,.72 C.42,.74,.38,.76,.35,.78 C.32,.8,.31,.84,.31,.88 L.31,1 M.3,.5 L.03,.59 L.03,.09 L.3,.09 L.3,.655',
  'M.7,.4 L.7,.47 L.2,.47 L.2,.03 L.355,.03 L.355,.4 L.705,.4 M.7,.5 L.86,.5 L.86,.95 L.69,.95 L.44,.66 L.46,.86 L.46,.95 L.3,.95 L.3,.49 L.46,.49 L.71,.78 L.69,.565 L.69,.5',
  'M.25,.94 C.16,.94,.11,.92,.11,.87 L.11,.53 C.11,.48,.15,.455,.23,.45 L.23,.3 C.23,.25,.26,.22,.31,.19 C.36,.16,.43,.15,.51,.15 C.59,.15,.66,.16,.71,.19 C.77,.22,.79,.26,.79,.3 L.79,.45 C.87,.45,.91,.48,.91,.53 L.91,.87 C.91,.92,.86,.94,.77,.94 L.24,.94 M.53,.2 C.49,.2,.45,.21,.42,.23 C.39,.25,.38,.27,.38,.3 L.38,.45 L.68,.45 L.68,.3 C.68,.27,.67,.25,.64,.23 C.61,.21,.58,.2,.53,.2 M.58,.82 L.58,.66 C.63,.65,.65,.63,.65,.6 C.65,.58,.64,.57,.61,.56 C.58,.55,.56,.54,.52,.54 C.48,.54,.46,.55,.43,.56 C.4,.57,.39,.59,.39,.6 C.39,.63,.41,.64,.46,.66 L.46,.82 L.57,.82',
].map((path) => [path, false, 0, 0]);
// From U+E0B0. An outline says so, and the numbers are how far it stays from the left and right.
const BACKSLASH = ['M-.5,-.5 L1.5,1.5', true, 1, 1];
const SLASH = ['M1.5,-.5 L-.5,1.5', true, 1, 1];
const POWERLINE = [
  ['M0,0 L1,.5 L0,1', false, 0, 2],
  ['M-1,-.5 L1,.5 L-1,1.5', true, 1, 1],
  ['M1,0 L0,.5 L1,1', false, 2, 0],
  ['M2,-.5 L0,.5 L2,1.5', true, 1, 1],
  ['M0,0 L0,1 C.552,1,1,.776,1,.5 C1,.224,.552,0,0,0', false, 0, 1],
  ['M.2,1 C.422,1,.8,.826,.78,.5 C.8,.174,.422,0,.2,0', true, 0, 1],
  ['M1,0 L1,1 C.448,1,0,.776,0,.5 C0,.224,.448,0,1,0', false, 1, 0],
  ['M.8,1 C.578,1,.2,.826,.22,.5 C.2,.174,.578,0,.8,0', true, 1, 0],
  ['M-.5,-.5 L1.5,1.5 L-.5,1.5', false, 0, 0],
  BACKSLASH,
  ['M1.5,-.5 L-.5,1.5 L1.5,1.5', false, 0, 0],
  SLASH,
  ['M1.5,-.5 L-.5,1.5 L-.5,-.5', false, 0, 0],
  SLASH,
  ['M-.5,-.5 L1.5,1.5 L1.5,-.5', false, 0, 0],
  BACKSLASH,
];

/** Fills a cell of `width` by `height` device pixels, whose corner is at 0,0, with a shape. */
export function drawShape(brush, chars, { width, height, ratio, fontSize }) {
  const code = chars.charCodeAt(0);
  if (code >= 0xe0a0) return powerline(code >= 0xe0b0 ? POWERLINE[code - 0xe0b0] : GIT[code - 0xe0a0]);
  if (code >= 0x2580) return blocks(code - 0x2580);
  return lines(code - 0x2500);

  function powerline([path, outline, left, right]) {
    const pixel = (fontSize / 12) * ratio;
    const shape = new Path2D();
    shape.addPath(new Path2D(path), { a: width - ((left + right) * pixel) / 2, d: height, e: (left * pixel) / 2 });
    brush.lineWidth = pixel;
    if (outline) brush.stroke(shape);
    else brush.fill(shape);
  }

  function blocks(n) {
    const fill = (x, y, w, h) => brush.fillRect((x * width) / 8, (y * height) / 8, (w * width) / 8, (h * height) / 8);
    if (n === 0) fill(0, 0, 8, 4);
    else if (n <= 8) fill(0, 8 - n, 8, n);
    else if (n < 16) fill(0, 0, 16 - n, 8);
    else if (n === 16) fill(4, 0, 4, 8);
    else if (n < 20) {
      const dots = SHADES[n - 17];
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (dots[y % dots.length][x % dots[0].length] === '1') brush.fillRect(x, y, 1, 1);
    } else if (n === 20) fill(0, 0, 8, 1);
    else if (n === 21) fill(7, 0, 1, 8);
    else [1, 2, 4, 8].forEach((quarter, i) => QUARTERS[n - 22] & quarter && fill(4 * (i & 1), 4 * (i >> 1), 4, 4));
  }

  function lines(n) {
    // On the half pixel, which is where a line one pixel wide is sharp.
    const at = (part, size) => (part ? Math.min(Math.round(part * size + 0.5) - 0.5, size) : 0);
    const spot = ([x, y]) => [at(x, width), at(y, height)];
    // In one go, or the soft edges of two lines that cross would add up.
    const stroke = (weight, ...paths) => {
      brush.lineWidth = weight * ratio;
      brush.beginPath();
      for (const [start, ...rest] of paths) {
        brush.moveTo(...spot(start));
        for (const point of rest) brush.lineTo(...spot(point));
      }
      brush.stroke();
    };
    const middle = [0.5, 0.5];
    const gap = { x: 0.15, y: (0.15 * width) / height };
    const dashes = DASHES[n & ~3];
    if (dashes) {
      for (let i = 0; i < dashes; i += 1) {
        const [from, to] = [(i + 0.2) / dashes, (i + 0.8) / dashes];
        stroke(n & 1 ? 3 : 1, n & 2 ? [[0.5, from], [0.5, to]] : [[from, 0.5], [to, 0.5]]);
      }
    } else if (n >= 0x50 && n < 0x6d) {
      const part = (mark, axis) => ({ 0: 0, 1: 1, 5: 0.5, '-': 0.5 - gap[axis], '+': 0.5 + gap[axis] })[mark];
      stroke(1, ...DOUBLES[n - 0x50].split(' ').map((line) => line.match(/../g).map(([x, y]) => [part(x, 'x'), part(y, 'y')])));
    } else if (n >= 0x6d && n < 0x71) {
      const right = n === 0x6d || n === 0x70;
      const down = n < 0x6f;
      const bend = spot([0.5, 0.5 + ((down ? 1 : -1) * gap.y) / 0.3]);
      brush.lineWidth = ratio;
      brush.beginPath();
      brush.moveTo(...spot([0.5, down ? 1 : 0]));
      brush.lineTo(...bend);
      brush.bezierCurveTo(...bend, ...spot(middle), ...spot([right ? 1 : 0, 0.5]));
      brush.stroke();
    } else if (n >= 0x71 && n < 0x74) {
      const both = [[[1, 0], [0, 1]], [[0, 0], [1, 1]]];
      stroke(1, ...(n === 0x73 ? both : [both[n - 0x71]]));
    } else {
      const i = 2 * (n < 0x50 ? n : n - 0x74 + 0x50);
      [1, 3].forEach((weight, heavy) => {
        const arms = [1, 2, 4, 8].filter((arm) => Number.parseInt(ARMS[i + heavy], 16) & arm);
        // Every two of them as one line, so that corners are filled.
        const pairs = arms.flatMap((arm, k) => arms.slice(k + 1).map((other) => [ENDS[arm], middle, ENDS[other]]));
        stroke(weight, ...(arms.length === 1 ? [[middle, ENDS[arms[0]]]] : pairs));
      });
    }
  }
}

// The lines over the cube. In every look the edge of a face that wants you is heavy, and a
// face you cannot see is heavy on the far side of the edge it lies beyond. Hairline draws the
// other edges too, as thin as the screen can, and lays each name along one.

import { FACETS } from './facets.js';

const GAP = 4;
const HEAVY = 6;
const HOVER = 2.5;

export function createLines(canvas) {
  const pen = canvas.getContext('2d');

  /**
   * @param {object} shape what solid() returned
   * @param {{x: number, y: number}} centre the middle of the cube's viewport, in the window
   * @param {{waiting: Set<number>, hovered: number|null, ink: string, drawn: boolean, names: HTMLElement[]}} state
   */
  return function draw(shape, centre, { waiting, hovered, ink, drawn, names }) {
    const dpr = devicePixelRatio || 1;
    const width = Math.round(innerWidth * dpr);
    const height = Math.round(innerHeight * dpr);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, width, height);
    if (!drawn && !waiting.size) return;

    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.strokeStyle = ink;
    pen.miterLimit = 20;
    const at = ([x, y]) => [x + centre.x, y + centre.y];
    const faces = shape.faces.map((face) => ({ ...face, outline: face.outline.map(at) }));
    const find = (face) => faces.find((each) => each.face === face.face);
    const edges = shape.edges
      .map((edge) => ({ ...edge, faces: edge.faces.map(find), a: at(edge.a), b: at(edge.b) }))
      .filter((edge) => edge.faces.some((face) => face.seen));
    const rim = edges.filter((edge) => edge.faces.some((face) => !face.seen));
    const silhouette = chain(rim.map((edge) => [edge.a, edge.b]))[0];
    const beyond = (face) => rim.filter((edge) => edge.faces.includes(face));

    for (const face of faces) {
      if (!waiting.has(face.face)) continue;
      if (face.seen) heavy([face.outline], face.outline, false, true);
      else if (beyond(face).length) heavy(chain(beyond(face).map((edge) => [edge.a, edge.b])), silhouette, true, false);
      // Square on, the face behind shares no edge with the one in front: a ring round it all.
      else heavy([ring(silhouette)], ring(silhouette), true, true);
    }
    if (!drawn) return;

    pen.lineWidth = 1 / dpr;
    for (const edge of edges) {
      pen.beginPath();
      const [a, b] = crisp(edge.a, edge.b, dpr);
      trace([a, b]);
      pen.stroke();
    }
    const under = faces.find((face) => face.face === hovered && face.seen);
    if (under) {
      pen.lineWidth = HOVER;
      pen.beginPath();
      trace(under.outline, true);
      pen.stroke();
    }

    const taken = new Set();
    for (const face of [...faces].sort((a, b) => b.seen - a.seen)) {
      const name = names.find((each) => Number(each.dataset.face) === face.face);
      const wants = waiting.has(face.face);
      const edge = face.seen ? lineFor(face, edges, faces, waiting) : wants && beyond(face).find((each) => !taken.has(each));
      const middle = face.outline.reduce(([x, y], [u, v]) => [x + u / face.outline.length, y + v / face.outline.length], [0, 0]);
      const inner = edge && !face.seen ? edge.faces.find((each) => each.seen) : null;
      let placed = false;
      if (edge) {
        taken.add(edge);
        const from = inner ? inner.outline.reduce(([x, y], [u, v]) => [x + u / inner.outline.length, y + v / inner.outline.length], [0, 0]) : middle;
        const away = wants ? (GAP + HEAVY) / 2 * (inner ? -1 : 1) : 0;
        placed = lay(name, edge.a, edge.b, from, away, Boolean(inner), dpr);
      } else if (wants) {
        const box = ring(silhouette);
        placed = lay(name, box[0], box[1], [box[0][0], box[0][1] + 99], -(GAP + HEAVY / 2), true, dpr);
      }
      name.classList.toggle('is-adrift', !placed);
    }
  };

  // A heavy line that keeps to one side of a path, a little off it.
  function heavy(paths, boundary, outside, closed) {
    pen.save();
    pen.beginPath();
    if (outside) pen.rect(0, 0, innerWidth, innerHeight);
    trace(boundary, true);
    pen.clip('evenodd');
    for (const path of paths) {
      pen.beginPath();
      trace(path, closed);
      pen.globalCompositeOperation = 'source-over';
      pen.lineWidth = 2 * (GAP + HEAVY);
      pen.stroke();
      pen.globalCompositeOperation = 'destination-out';
      pen.lineWidth = 2 * GAP;
      pen.stroke();
    }
    pen.restore();
  }

  function trace(points, closed = false) {
    points.forEach(([x, y], index) => (index ? pen.lineTo(x, y) : pen.moveTo(x, y)));
    if (closed) pen.closePath();
  }

  // Lays a name along a line and opens the line for it. `from` is a point on the side the
  // name is moved towards by `away`.
  function lay(name, a, b, from, away, centred, dpr) {
    if (b[0] < a[0] - 0.5 || (Math.abs(b[0] - a[0]) <= 0.5 && b[1] > a[1])) [a, b] = [b, a];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const width = name.offsetWidth;
    const tall = name.offsetHeight;
    if (length < width + 16) return false;
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const side = Math.sign((from[0] - a[0]) * -uy + (from[1] - a[1]) * ux) || 1;
    const along = centred ? (length - width) / 2 : Math.min(length - width - 8, Math.max(18, length * 0.05));
    const x = a[0] + ux * along - uy * side * away;
    const y = a[1] + uy * along + ux * side * away;
    name.style.transform = `matrix(${ux},${uy},${-uy},${ux},${x + uy * tall / 2},${y - ux * tall / 2})`;
    pen.save();
    pen.setTransform(ux * dpr, uy * dpr, -uy * dpr, ux * dpr, x * dpr, y * dpr);
    pen.clearRect(0, -9, width, 18);
    pen.restore();
    return true;
  }
}

// Where a name sits: on the outline if it can, and under the face before over it. A cap's
// name keeps off the edge its words begin at, and off a line that calls for another face.
function lineFor(face, edges, faces, waiting) {
  const fore = faces.find((each) => each.face === 0).normal;
  const down = Math.sin((FACETS.find((each) => each.face === face.face).angle * Math.PI) / 180);
  const begins = (edge) => edge.faces.find((each) => each !== face).normal.reduce((sum, value, i) => sum + value * fore[i], 0) * down < -0.5;
  const calls = (edge) => edge.faces.some((each) => each !== face && !each.seen && waiting.has(each.face));
  const mine = edges.filter((edge) => edge.faces.includes(face));
  const length = (edge) => Math.hypot(edge.a[0] - edge.b[0], edge.a[1] - edge.b[1]);
  const rank = (edge) => (edge.faces.every((each) => each.seen) ? 10 : 0)
    + (face.cap ? begins(edge) + 2 * calls(edge) - length(edge) / 1e4 : { bottom: 0, top: 1, side: 2 }[edge.where]);
  return mine.sort((a, b) => rank(a) - rank(b))[0];
}

const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;

// Joins loose segments end to end, whichever way round each one came.
function chain(segments) {
  const left = segments.map((each) => [...each]);
  const runs = [];
  while (left.length) {
    const run = left.pop();
    for (let i = 0; i < left.length; i += 1) {
      const [a, b] = left[i];
      if (same(run.at(-1), a)) run.push(b);
      else if (same(run.at(-1), b)) run.push(a);
      else if (same(run[0], b)) run.unshift(a);
      else if (same(run[0], a)) run.unshift(b);
      else continue;
      left.splice(i, 1);
      i = -1;
    }
    runs.push(run);
  }
  return runs;
}

function ring(points) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const off = 2 * GAP + HEAVY;
  const [l, r, t, b] = [Math.min(...xs) - off, Math.max(...xs) + off, Math.min(...ys) - off, Math.max(...ys) + off];
  return [[l, t], [r, t], [r, b], [l, b]];
}

// A level or upright line sits on whole pixels, or it is drawn two wide and half as dark.
function crisp(a, b, dpr) {
  const snap = (value) => (Math.round(value * dpr - 0.5) + 0.5) / dpr;
  if (Math.abs(a[0] - b[0]) < 0.3) return [[snap(a[0]), a[1]], [snap(a[0]), b[1]]];
  if (Math.abs(a[1] - b[1]) < 0.3) return [[a[0], snap(a[1])], [b[0], snap(a[1])]];
  return [a, b];
}

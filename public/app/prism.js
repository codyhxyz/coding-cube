// Where each face sits, for a renderer that has no CSS to ask. The shape is facets.js's: the
// same angles, the same drum fit and the same clipped caps, with one cube width as the unit
// and CSS's axes (y down, z towards the viewer).

import { drumScale } from './facets.js';
import { rotate, turn } from './orientation.js';

/** `perspective: 3400px` in styles.css. */
export const PERSPECTIVE = 3400;

/**
 * One entry per facet: its width in cubes, the axes and centre that carry it into the
 * prism, and its outline in its own coordinates, from -0.5 to 0.5.
 */
export function placeFaces(facets) {
  const sides = facets.filter((facet) => !facet.cap).length;
  const apothem = 0.5 / Math.tan(Math.PI / sides);
  const square = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  return facets.map((facet) => {
    const way = turn(facet.cap ? [1, 0, 0] : [0, 1, 0], facet.angle);
    const normal = rotate(way, [0, 0, 1]);
    const wide = facet.cap && sides !== 4;
    return {
      face: facet.face,
      size: wide ? Math.SQRT2 / drumScale(facets.length) : 1,
      outline: wide ? capOutline(sides, facet.angle) : square,
      right: rotate(way, [1, 0, 0]),
      down: rotate(way, [0, 1, 0]),
      normal,
      centre: normal.map((value) => value * (facet.cap ? 0.5 : apothem)),
    };
  });
}

// capClipPath() in facets.js as numbers; tests/engine.mjs holds the two together.
function capOutline(sides, angle) {
  const flip = angle < 0 ? -1 : 1;
  return Array.from({ length: sides }, (_, vertex) => {
    const phi = ((vertex + 0.5) * 2 * Math.PI) / sides;
    return [Math.sin(phi) / 2, (flip * Math.cos(phi)) / 2];
  });
}

/** The face nearest the viewer. */
export function nearestFace(places, q) {
  return places.reduce((best, place) => (rotate(q, place.normal)[2] > rotate(q, best.normal)[2] ? place : best)).face;
}

/**
 * Column-major, from a face's outline coordinates to clip space. `scale` is the rig's
 * scale3d() and `push` its translateZ(-push). Depth is left at zero: a prism is convex, so
 * the faces that point at the viewer never cover one another.
 */
export function faceMatrix(place, { turn: q, scale = 1, push = 0, cube }, { width, height, originY = 0.5 }) {
  const size = cube * scale;
  const axis = (vector, length) => rotate(q, vector).map((value) => value * length);
  const centre = axis(place.centre, size);
  centre[2] -= push;
  const columns = [axis(place.right, size * place.size), axis(place.down, size * place.size), [0, 0, 0], centre];
  // CSS perspective about (50%, originY): a point at depth z is drawn P / (P - z) as far
  // from that origin as it is laid out. The cube itself is centred in the canvas.
  const lift = (0.5 - originY) * height;
  return columns.flatMap(([x, y, z], index) => {
    const one = index === 3 ? 1 : 0;
    const w = one - z / PERSPECTIVE;
    return [(2 * x) / width, (-2 * (y + lift * one - lift * w)) / height, 0, w];
  });
}

/** Whether a face shows its front: does its outline still run clockwise on the screen? */
export function isFacing(m) {
  return m[0] * (m[5] * m[15] - m[7] * m[13]) - m[1] * (m[4] * m[15] - m[7] * m[12]) + m[3] * (m[4] * m[13] - m[5] * m[12]) < 0;
}

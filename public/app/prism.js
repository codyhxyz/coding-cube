// Where each face sits, for a renderer that has no CSS to ask. The shape is facets.js's: the
// same angles, the same drum fit and the same clipped caps, with one cube width as the unit
// and CSS's axes (y down, z towards the viewer).

import { drumScale } from './facets.js';

// Turns are quaternions, [x, y, z, w].
const multiply = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** A turn of `degrees` about an axis one long. */
export function turn(axis, degrees) {
  const half = (degrees * Math.PI) / 360;
  return [...axis.map((value) => value * Math.sin(half)), Math.cos(half)];
}

/** The turn styles.css spells rotateX(x) rotateY(y), which is how facets.js stores a view. */
export const fromView = ({ x, y }) => multiply(turn([1, 0, 0], x), turn([0, 1, 0], y));

export function rotate([x, y, z, w], [a, b, c]) {
  const tx = 2 * (y * c - z * b);
  const ty = 2 * (z * a - x * c);
  const tz = 2 * (x * b - y * a);
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
}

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

/**
 * Column-major, from a face's outline coordinates to clip space. The rest is in CSS pixels:
 * `cube` is a side's width with its scale3d() in it, `middle` and `vanishing` are heights in
 * the canvas, of the rig's centre and of the perspective-origin. Both are half way across.
 * Depth is left at zero: a prism is convex, so the faces that point at the viewer never
 * cover one another.
 */
export function faceMatrix(place, { turn: q, cube }, { width, height, middle, vanishing, perspective }) {
  const axis = (vector, length) => rotate(q, vector).map((value) => value * length);
  const columns = [axis(place.right, cube * place.size), axis(place.down, cube * place.size), [0, 0, 0], axis(place.centre, cube)];
  return columns.flatMap(([x, y, z], index) => {
    const one = index === 3 ? 1 : 0;
    // A point at depth z is drawn P / (P - z) as far from the origin as it is laid out.
    const w = one - z / perspective;
    return [(2 * x) / width, w - (2 * (y + (middle - vanishing) * one + vanishing * w)) / height, 0, w];
  });
}

/** Whether a face shows its front: does its outline still run clockwise on the screen? */
export function isFacing(m) {
  return m[0] * (m[5] * m[15] - m[7] * m[13]) - m[1] * (m[4] * m[15] - m[7] * m[12]) + m[3] * (m[4] * m[13] - m[5] * m[12]) < 0;
}

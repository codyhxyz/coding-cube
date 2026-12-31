// The cube is a prism: N-2 side panels evenly spaced around the vertical axis, plus a top
// and a bottom cap. At six faces that is a square prism, which is a cube.
//
// A face is called by its number, because everything else already does: its Herdr tab is
// "Face 3", its cloud shell is `face-3`, and `coding-cloud --face 3` opens it.

import {
  clampFaceCount,
  DEFAULT_FACE_COUNT,
  MAX_FACE_COUNT,
  MIN_FACE_COUNT,
} from './face-count.js';

export {
  DEFAULT_FACE_COUNT as DEFAULT_FACES,
  MAX_FACE_COUNT as MAX_FACES,
  MIN_FACE_COUNT as MIN_FACES,
} from './face-count.js';

// The caps hold face indices 4 and 5 at every count, so widening the prism never
// renames a face or moves an agent onto a different panel — the sides that appear take
// the unused indices at the end. Face index f is always shell `face-${f + 1}`.
const CAPS = [
  { face: 4, name: 'Face 5', place: 'top', view: { x: -90, y: 0 }, angle: 90 },
  { face: 5, name: 'Face 6', place: 'bottom', view: { x: 90, y: 0 }, angle: -90 },
];

// The sides in the order they sit around the drum, clockwise from the front: with four of
// them that is front, right, back, left, which is why face 3 comes before face 2.
const SIDES = [0, 2, 1, 3, 6, 7, 8, 9];
const FOUR_SIDES = ['front', 'right', 'back', 'left'];

// Out of range is clamped, never fatal: this value reaches us from a slider, from
// localStorage and from the gateway, and any of them can be stale or hand-edited.
export function clampFaces(value, fallback = DEFAULT_FACE_COUNT) {
  return clampFaceCount(value, fallback).faces;
}

export function buildFacets(count = DEFAULT_FACE_COUNT) {
  const faces = clampFaces(count);
  const sides = faces - CAPS.length;
  const step = 360 / sides;
  return [
    ...SIDES.slice(0, sides).map((face, ring) => {
      const angle = normalizeAngle(ring * step);
      return {
        face,
        name: `Face ${face + 1}`,
        place: sides === 4 ? FOUR_SIDES[ring] : `side ${ring + 1} of ${sides}`,
        cap: false,
        ring,
        angle,
        // Looking at a panel rotated by angle means turning the rig back by the same
        // amount. Square on, with no tilt: a face in use is read, not admired.
        view: { x: 0, y: normalizeAngle(-angle) },
      };
    }),
    ...CAPS.map((cap) => ({ ...cap, cap: true })),
  ].sort((a, b) => a.face - b.face);
}

// Panels keep one constant width, so each extra side buys a wider drum — 1.85x across
// at ten faces, which would leave the frame on a phone. This scales the whole prism
// back to the square prism's circumradius. It is exactly 1 at four sides, so six faces
// are scaled by an identity matrix and nothing moves.
export function drumScale(count = DEFAULT_FACE_COUNT) {
  const sides = clampFaces(count) - CAPS.length;
  return Math.sin(Math.PI / sides) / Math.sin(Math.PI / 4);
}

// The caps are square panels closing an N-gon, which is exactly right for a square
// prism and wrong for every wider one. A square whose corners sit on the drum's
// circumcircle puts those corners in the middle of a FLAT, not on a vertex, so they
// hang outside the silhouette — measured 10.1% past the drum at seven faces, 11.5% at
// eight, 8.2% at ten — and the lid reads as a kite stuck through the drum. Past four
// sides the cap is therefore grown to the drum's circumdiameter and clipped to the
// same polygon the sides describe, so it ends exactly where the drum does.
//
// Four sides is left completely alone: there the square IS the polygon, and clipping
// it would shave off the border and the 8px radius that make the cube's top face what
// it is. Every value below is null at six faces so nothing is applied at all.
export function capSize(count) {
  const sides = sideCount(count);
  // Circumdiameter = W / sin(180/S), and drumScale() is sin(180/S) / sin(45).
  return sides === 4 ? null : `calc(var(--cube) * ${round(Math.SQRT2 / drumScale(count))})`;
}

// Content has to live inside the polygon, not inside its bounding box, or the header
// bar sits in a clipped-away corner and the face loses its name.
export function capPadding(count) {
  const sides = sideCount(count);
  if (sides === 4) return null;
  // Largest centred axis-aligned square inside the polygon: for every edge normal the
  // square's support s * (|cos| + |sin|) must stay within the apothem.
  const apothem = Math.cos(Math.PI / sides);
  const step = (2 * Math.PI) / sides;
  const half = Math.min(...Array.from({ length: sides }, (_, edge) => {
    const angle = edge * step;
    return apothem / (Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle)));
  }));
  // The element is 2 units across for a circumradius of 1, so this is a fraction of it.
  return `${round(50 * (1 - half))}%`;
}

// The drum's cross-section, drawn in the cap's own coordinates.
export function capClipPath(count, angle) {
  const sides = sideCount(count);
  if (sides === 4) return null;
  // rotateX(90deg) maps the panel's local y onto world +z and rotateX(-90deg) onto
  // world -z, so the two caps see the same drum mirrored. Getting this wrong is
  // invisible at an even side count and visibly twists the lid at an odd one.
  const flip = angle < 0 ? -1 : 1;
  const step = (2 * Math.PI) / sides;
  const points = Array.from({ length: sides }, (_, vertex) => {
    // Vertices sit halfway between neighbouring side normals, at the circumradius —
    // which is half the element, now that the element is the circumdiameter.
    const phi = vertex * step + step / 2;
    return `${round(50 + 50 * Math.sin(phi))}% ${round(50 + flip * 50 * Math.cos(phi))}%`;
  });
  return `polygon(${points.join(', ')})`;
}

// The face a swipe brings in, as on a touchscreen: the content follows the hand, so a
// swipe left slides in the side to the right (one step clockwise round the ring) and a
// swipe down pulls the top in from above. A cap has no ring position of its own, so it
// answers for `side`, the side it was entered from: the opposite swipe goes back there,
// and a sideways one moves on round the ring as if the cap were not there.
export function neighbourFace(face, direction, side = face, facets = FACETS) {
  const from = facets.find((facet) => facet.face === face);
  if (!from) return null;
  const top = facets.find((facet) => facet.cap && facet.angle > 0);
  const bottom = facets.find((facet) => facet.cap && facet.angle < 0);
  const sides = facets.filter((facet) => !facet.cap);
  const base = from.cap ? sides.find((facet) => facet.face === side) || sides.find((facet) => facet.ring === 0) : from;
  const step = { left: 1, right: -1 }[direction];
  if (step) return sides.find((facet) => facet.ring === (base.ring + step + sides.length) % sides.length).face;
  if (direction === 'down') return from === bottom ? base.face : from === top ? null : top.face;
  if (direction === 'up') return from === top ? base.face : from === bottom ? null : bottom.face;
  return null;
}

// Which way a face points once the rig has turned, under the rotateX(rx) rotateY(ry) that
// styles.css applies: x is right, y is down and z is towards the viewer.
function normal(facet, rotation) {
  const rx = radians(rotation.x);
  const ry = radians(rotation.y);
  const a = radians(facet.angle);
  const [nx, ny, nz] = facet.cap ? [0, -Math.sin(a), Math.cos(a)] : [Math.sin(a), 0, Math.cos(a)];
  const depth = Math.cos(ry) * nz - Math.sin(ry) * nx;
  return {
    x: Math.cos(ry) * nx + Math.sin(ry) * nz,
    y: Math.cos(rx) * ny - Math.sin(rx) * depth,
    z: Math.sin(rx) * ny + Math.cos(rx) * depth,
  };
}

/** The face nearest the viewer. */
export function frontFace(rotation, facets = FACETS) {
  return facets.reduce((best, facet) => {
    const { z } = normal(facet, rotation);
    return z > best.z ? { z, face: facet.face } : best;
  }, { z: -Infinity, face: null }).face;
}

// How much light a face catches, 0 to 1, from a lamp above, left of and in front of the
// cube. It is the light in the icon: the top brightest, the left in between, the right in
// shade. The lamp stays put, so turning the cube is what changes a face's colour.
export function faceLight(facet, rotation) {
  const { x, y, z } = normal(facet, rotation);
  return Math.max(0, Math.min(1, (-0.45 * x - 0.8 * y + 0.4 * z + 0.25) / 1.15));
}

function radians(degrees) {
  return (degrees * Math.PI) / 180;
}

function sideCount(count) {
  return clampFaces(count) - CAPS.length;
}

function round(value) {
  return Math.round(value * 10_000) / 10_000;
}

// Into (-180, 180], so a four-sided ring emits the literal 180deg and -90deg the cube
// has always used rather than the equivalent 180deg and 270deg.
function normalizeAngle(degrees) {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

// terminals.js and space.js import this binding directly. It is reassigned rather than
// mutated in place so every importer moves to the new list at the same instant through
// the ES module live binding.
export let FACETS = buildFacets(DEFAULT_FACE_COUNT);

export function setFaceCount(count) {
  FACETS = buildFacets(count);
  return FACETS;
}

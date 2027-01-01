// The prism as numbers: the same shape, pose and perspective that styles.css gives the
// panels, for the things that are drawn around them. Lengths are in CSS pixels, y is down
// and z comes towards the viewer, as CSS has it.
import { drumScale, FACETS } from './facets.js';

/** How far away the viewer stands, in cube widths. styles.css has the same number. */
export const DEPTH = 4.4;

/**
 * @param {{cube: number, rx: number, ry: number, scale: number}} pose
 * @returns faces in FACETS order, each with its turned `normal`, `corners` (3D, clockwise as
 *   you read it), `outline` (the same corners on screen, from the middle of the viewport) and
 *   whether it is `seen`; and `edges`, each once, with the two faces that share it.
 */
export function solid({ cube, rx, ry, scale }) {
  const sides = FACETS.filter((facet) => !facet.cap).sort((a, b) => a.ring - b.ring);
  const crown = FACETS.find((facet) => facet.cap && facet.angle > 0);
  const keel = FACETS.find((facet) => facet.cap && facet.angle < 0);
  const size = cube * scale * drumScale(FACETS.length);
  const half = size / 2;
  const step = (2 * Math.PI) / sides.length;
  const apothem = half / Math.tan(step / 2);
  const radius = half / Math.sin(step / 2);
  const eye = cube * DEPTH;
  const turn = turner(rx, ry);

  const project = ([x, y, z]) => [x * eye / (eye - z), y * eye / (eye - z)];
  // Corner i stands between side i and the next one round.
  const post = (i, y) => turn([Math.sin((i + 0.5) * step) * radius, y, Math.cos((i + 0.5) * step) * radius]);
  const top = sides.map((_, i) => post(i, -half));
  const bottom = sides.map((_, i) => post(i, half));
  const before = (i) => (i + sides.length - 1) % sides.length;

  const make = (facet, normal, distance, corners) => {
    const n = turn(normal);
    return {
      face: facet.face,
      cap: facet.cap,
      normal: n,
      distance,
      corners,
      outline: corners.map(project),
      // The eye is on the outer side of the face's plane.
      seen: n[2] * eye > distance,
    };
  };
  const made = [
    ...sides.map((facet, i) => make(
      facet,
      [Math.sin(i * step), 0, Math.cos(i * step)],
      apothem,
      [top[before(i)], top[i], bottom[i], bottom[before(i)]],
    )),
    make(crown, [0, -1, 0], half, [...top].reverse()),
    make(keel, [0, 1, 0], half, bottom),
  ];
  const faces = FACETS.map((facet) => made.find((each) => each.face === facet.face));
  const by = (facet) => made.find((each) => each.face === facet.face);
  const edge = (a, b, where, p, q) => ({ faces: [by(a), by(b)], where, a: project(p), b: project(q) });
  const edges = sides.flatMap((facet, i) => [
    edge(facet, sides[(i + 1) % sides.length], 'side', top[i], bottom[i]),
    edge(facet, crown, 'top', top[before(i)], top[i]),
    edge(facet, keel, 'bottom', bottom[before(i)], bottom[i]),
  ]);
  return { faces, edges, size, eye };
}

/** rotateX(rx) rotateY(ry), as the rig has it. */
export function turner(rx, ry) {
  const a = (rx * Math.PI) / 180;
  const b = (ry * Math.PI) / 180;
  return ([x, y, z]) => {
    const u = x * Math.cos(b) + z * Math.sin(b);
    const w = z * Math.cos(b) - x * Math.sin(b);
    return [u, y * Math.cos(a) - w * Math.sin(a), y * Math.sin(a) + w * Math.cos(a)];
  };
}

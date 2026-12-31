// The shots where someone is using the cube: what the hand does, and the part of session.json on screen.
// Turning and focusing copy space.js: 0.28 degrees to a pixel, and 420 ms to a face you click. t is seconds into the shot.
import { ease, out, mix, timeline } from './cube.mjs';
const PULSE = 0.2491, FOCUS = 0.42, TURN = 90 / 0.28; // the strings play four pulses to a beat; pixels of drag to a quarter turn
const VIEW = [[-8, 0], [-8, 180], [-8, -90], [-8, 90], [-88, 0], [82, 0]], near = (to, now) => to + 360 * Math.round((now - to) / 360);
const [FORE, AFT, STARBOARD, PORT, CROWN, KEEL] = [0, 1, 2, 3, 4, 5];
const flick = PULSE * 2; // a turn starts on the cut and lands on the second pulse

/** drag: [start, end, dx, dy, x, y]. click: [time, face, x, y]. clock: film seconds to recording seconds. */
const USE = {
  // Click the front, give it a job.
  coaster:    { from: [-20, 32], s: 740, clock: [[0, 1.0], [0.75, 1.0], [2.95, 4.75], [3.7, 5.6]], acts: [{ click: [0.45, FORE, 860, 470] }], push: [0.5, 1.5, 1450, 0, 235] },
  // Look in on the next one while the first reads. Its code lands.
  brownstone: { from: [-13, 16], s: 780, clock: [[0, 9], [1.5, 15.5], [2.1, 16.8], [2.3, 17.2], [3.87, 18.3]], acts: [{ drag: [0.75, 1.55, -TURN, 0, 1240, 560] }] },
  // The tests are on top. Pull it down and watch them.
  terminal:   { from: [-13, 7], s: 740, clock: [[0, 17.0], [1.5, 17.6], [2.0, 18.0], [2.7, 19.1], [3.4, 21.3], [4.4, 21.6]], acts: [{ drag: [0.6, 1.35, 0, 215, 1150, 400] }] },
  church:     { from: [-18, 38], s: 800, clock: [[0, 20.0], [0.45, 20.4], [1, 21.5]], acts: [{ click: [0.04, FORE, 1010, 600] }] },
  chrysler:   { from: [-13, -16], s: 780, clock: [[0, 23.0], [0.5, 23.6], [1, 24.6]], acts: [{ drag: [0, flick, TURN, 0, 800, 560] }] },
  flatiron:   { from: [-13, 74], s: 780, clock: [[0, 25.2], [1, 26.4]], acts: [{ drag: [0, flick, -TURN, 0, 1140, 540] }] },
  ticker:     { from: [-13, -7], s: 740, clock: [[0, 23.0], [0.45, 23.5], [0.72, 24.5], [0.97, 25.7]], acts: [{ drag: [0, flick, 0, 215, 1130, 400] }] },
  getalife:   { from: [-13, 7], s: 780, clock: [[0, 25.0], [1, 26.6]], acts: [{ drag: [0, flick, 0, -300, 1130, 740] }] },
  // One agent is still thinking.
  railyard:   { from: [-13, 106], s: 780, clock: [[0, 30], [1, 34]], acts: [{ drag: [0, flick, TURN, 0, 800, 560] }] },
  square:     { from: [-18, 146], s: 800, clock: [[0, 36.9], [0.48, 37.25], [1, 38.0]], acts: [{ click: [0.04, AFT, 900, 600] }] },
  // Two quarter turns, past the ones that are finished.
  crowd:      { from: [-13, 196], s: 780, clock: [[0, 44], [1, 46]], acts: [{ drag: [0, PULSE * 1.5, -TURN, 0, 1150, 540] }, { drag: [PULSE * 2, PULSE * 3.5, -TURN, 0, 1150, 540] }] },
  grate:      { from: [-76, 7], s: 760, clock: [[0, 37.8], [0.24, 38.5], [0.5, 38.9], [0.75, 40]], acts: [] },
};
export function use(id, t) {
  const U = USE[id]; let [rx, ry] = U.from, s = U.s, x = 0, y = 15, focus = null, hand = null;
  for (const [i, a] of U.acts.entries()) {
    const [t0, end, px, py] = a.drag ? [a.drag[0], a.drag[1], a.drag[4], a.drag[5]] : [a.click[0], a.click[0] + 0.1, a.click[2], a.click[3]];
    if (t < t0) { if (!hand) hand = { x: px, y: py }; hand = { x: mix(px, hand.x, i ? 1 - ease((t - (t0 - 0.12)) / 0.12) : 0), y: mix(py, hand.y, i ? 1 - ease((t - (t0 - 0.12)) / 0.12) : 0) }; if (!i) { const k = 1 - out((t - t0 + 0.6) / 0.55); hand.x += 90 * k; hand.y += 130 * k; } break; }
    hand = { x: px, y: py, down: t < end };
    if (a.drag) { const [, , dx, dy] = a.drag, k = ease((t - t0) / (end - t0)); rx -= dy * 0.28 * k; ry += dx * 0.28 * k; hand.x += dx * k; hand.y += dy * k; }
    else { const [vx, vy] = VIEW[a.click[1]], k = out((t - t0) / FOCUS); rx = mix(rx, vx, k); ry = mix(ry, near(vy, ry), k); s *= mix(1, 1.08, k); focus = a.click[1]; }
  }
  if (U.push) { const [a, b, to, px, py] = U.push, k = ease((t - a) / (b - a)); s = mix(s, to, k); x = px * k; y = mix(y, py, k); if (hand) { hand.x += 260 * k; hand.y += 330 * k; } }
  return { cam: { rx, ry, s, x, y }, focus, hand, rec: timeline(U.clock)(t) };
}

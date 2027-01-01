// The shots where someone is using the cube: what the hand does, and the part of session.json on screen.
// Turning and focusing copy space.js: 0.28 degrees to a pixel, and 420 ms to a face you click. t is seconds into the shot.
import { ease, out, mix, timeline, track, pile } from './cube.mjs';
const PULSE = 0.2491, FOCUS = 0.42, TURN = 90 / 0.28; // the strings play four pulses to a beat; pixels of drag to a quarter turn
const VIEW = [[-8, 0], [-8, 180], [-8, -90], [-8, 90], [-88, 0], [82, 0]], near = (to, now) => to + 360 * Math.round((now - to) / 360);
const [FORE, AFT, STARBOARD, PORT, CROWN, KEEL] = [0, 1, 2, 3, 4, 5];
const flick = PULSE * 2; // a turn starts on the cut and lands on the second pulse

/** drag: [start, end, dx, dy, x, y]. click: [time, face, x, y]. clock: film seconds to recording seconds. */
const USE = {
  // Which window? Then the six of them fold up.
  coaster:    { from: [0, 0], s: 557, clock: [[0, 1.0], [4, 1.0]], acts: [],
    pile: { flips: [[0, 0], [0.45, 3], [0.8, 1], [1.12, 2]], lay: [1.4, 0.5], fold: [2.0, 0.95], spread: 1.15 }, clicks: [[0.45, 1200, 250], [0.8, 640, 270], [1.12, 1380, 800]],
    cams: [[0, [0, 0, 570, 0, 0]], [1.4, [0, 0, 557, 0, 0]], [1.9, [0, 0, 250, -125, 0]], [2.0, [0, 0, 250, -125, 0]], [3.0, [-21, 28, 700, 0, 15]], [3.7, [-20, 34, 720, 0, 15]]] },
  // Click the front, give it a job.
  brownstone: { from: [-20, 32], s: 740, clock: [[0, 1.0], [0.75, 1.0], [2.95, 4.75], [3.87, 5.8]], acts: [{ click: [0.45, FORE, 860, 470] }], push: [0.5, 1.5, 1450, 0, 235] },
  // The tests are on top. Pull it down and watch them. The first time it takes a moment.
  terminal:   { from: [-13, 7], s: 740, clock: [[0, 17.0], [1.5, 17.6], [2.0, 18.0], [2.7, 19.1], [3.4, 21.3], [4.4, 21.6]], acts: [{ drag: [0.6, 1.4, 0, 215, 1150, 400] }] },
  church:     { from: [-18, 38], s: 800, clock: [[0, 20.0], [0.45, 20.4], [1, 21.5]], acts: [{ click: [0.04, FORE, 1010, 600] }] },
  chrysler:   { from: [-13, -16], s: 780, clock: [[0, 23.0], [0.5, 23.6], [1, 24.6]], acts: [{ drag: [0, flick, TURN, 0, 800, 560] }] },
  flatiron:   { from: [-13, 74], s: 780, clock: [[0, 25.2], [1, 26.4]], acts: [{ drag: [0, flick, -TURN, 0, 1140, 540] }] },
  // The tests again, quicker. Three still fail.
  ticker:     { from: [-13, -7], s: 740, clock: [[0, 23.0], [0.35, 23.5], [0.5, 24.5], [0.72, 25.7]], acts: [{ drag: [0, PULSE * 1.5, 0, 215, 1130, 400] }] },
  // Past the one that is finished, to the one that is not.
  getalife:   { from: [-13, 16], s: 780, clock: [[0, 28.6], [1, 30.6]], acts: [{ drag: [0, PULSE * 1.5, -TURN, 0, 1150, 540] }, { drag: [PULSE * 2, PULSE * 3.5, -TURN, 0, 1150, 540] }] },
  railyard:   { from: [-10, 196], s: 820, clock: [[0, 30.8], [1, 36.6]], acts: [], push: [-0.4, 1.4, 1200, 0, 190] },
  // Quicker again. Still three.
  square:     { from: [-13, 7], s: 740, clock: [[0, 36.4], [1, 36.9]], acts: [{ drag: [0, PULSE, 0, 215, 1130, 400] }] },
  crowd:      { from: [-18, 146], s: 800, clock: [[0, 36.9], [0.46, 37.25], [1, 38.0]], acts: [{ click: [0.04, AFT, 900, 600] }] },
  // Without looking.
  grate:      { from: [-13, 7], s: 740, clock: [[0, 37.9], [0.22, 38.5], [0.27, 39.0], [0.75, 40]], acts: [{ drag: [0, PULSE * 0.7, 0, 225, 1130, 380] }] },
};
export function use(id, t, look) {
  const U = USE[id];
  if (U.pile) { // hunting: one click after another
    const v = track(U.cams.map(([at, [rx, ry, s, x, y]]) => [at, { rx, ry, s, x, y }]))(t), i = U.clicks.findLastIndex(([at]) => t >= at), a = U.clicks[i] ?? [0, 960, 640], b = U.clicks[i + 1] ?? a, k = ease((t - (b[0] - 0.26)) / 0.24);
    return { cam: v, focus: null, hand: t < 1.6 ? { x: mix(a[1], b[1], k), y: mix(a[2], b[2], k), down: i >= 0 && t < a[0] + 0.1 } : null, rec: 1.0, extra: pile(t, { ...U.pile, look }) };
  }
  let [rx, ry] = U.from, s = U.s, x = 0, y = 15, focus = null, hand = null;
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

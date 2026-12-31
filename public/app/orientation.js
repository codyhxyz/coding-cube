// Which way the cube is turned. Input only ever moves a target; step() is called once per
// drawn frame and is the only place that target becomes what is on screen.
//
// The turn is a quaternion in the space CSS uses: x right, y down, z towards the viewer. A
// drag turns the cube about the screen's own axes, so the face under the hand follows the
// hand whichever way up the cube is. Two angles could not do that: past 90 degrees of tilt
// every sideways drag ran backwards.

const DEGREES_PER_PIXEL = 0.28;
const MAX_SPEED = 540; // degrees a second
const STOP_SPEED = 2;
const WINDOW_MS = 80; // how much of the end of a drag decides the throw
const EASE_MS = 420;
const MIN_ZOOM = 0.72;
const MAX_ZOOM = 1.42;

export const multiply = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** A turn of `degrees` about an axis; the axis need not be a unit vector. */
export function turn(axis, degrees) {
  const length = Math.hypot(...axis);
  if (!length || !degrees) return [0, 0, 0, 1];
  const half = (degrees * Math.PI) / 360;
  const s = Math.sin(half) / length;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/** The turn styles.css spells rotateX(x) rotateY(y), which is how facets.js stores a view. */
export const fromView = ({ x, y }) => multiply(turn([1, 0, 0], x), turn([0, 1, 0], y));

export function rotate([x, y, z, w], [a, b, c]) {
  const tx = 2 * (y * c - z * b);
  const ty = 2 * (z * a - x * c);
  const tz = 2 * (x * b - y * a);
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
}

/** The same view with the roll taken out, turned about the line of sight so the face in
    front stays in front. Looking straight at a cap there is no roll to speak of. */
export function levelled(q) {
  const [x, y] = rotate(q, [0, -1, 0]);
  if (Math.hypot(x, y) < 0.05) return q;
  return multiply(turn([0, 0, 1], (Math.atan2(-x, -y) * 180) / Math.PI), q);
}

export function slerp(a, b, t) {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  // q and -q are the same turn, and only one of them is the short way there.
  const sign = dot < 0 ? -1 : 1;
  dot = Math.min(1, dot * sign);
  const angle = Math.acos(dot);
  const s = Math.sin(angle);
  const from = s < 1e-6 ? 1 - t : Math.sin((1 - t) * angle) / s;
  const to = (s < 1e-6 ? t : Math.sin(t * angle) / s) * sign;
  return normalize(a.map((value, i) => value * from + b[i] * to));
}

function normalize(q) {
  const length = Math.hypot(...q);
  return q.map((value) => value / length);
}

/**
 * Times are milliseconds on one clock: pass event.timeStamp to the input methods and the
 * requestAnimationFrame time to step().
 */
export function createOrientation({ view = { x: -22, y: 34 }, settleSeconds = 10, onChange = () => {} } = {}) {
  let target = fromView(view);
  let zoom = 1;
  let velocity = [0, 0]; // degrees a second about the screen's x and y
  let samples = null; // the drag in progress, or null
  let ease = null;
  let last = null;
  const shown = { turn: target, zoom };

  const still = () => {
    velocity = [0, 0];
    ease = null;
    last = null;
  };
  const easeTo = (to, toZoom) => {
    still();
    samples = null;
    ease = { from: shown.turn, to, fromZoom: shown.zoom, toZoom, start: null };
    onChange();
  };

  return {
    /** What step() last put on screen. */
    shown,
    settleSeconds,
    get dragging() {
      return samples !== null;
    },

    // Also how a second finger joins: grab again at the midpoint of the pair.
    grab(x, y, time) {
      // Catch the cube where it is seen, not where it was heading.
      target = shown.turn;
      zoom = shown.zoom;
      still();
      samples = [{ x, y, time }];
      onChange();
    },
    drag(x, y, time) {
      if (!samples) return;
      const from = samples.at(-1);
      const dx = x - from.x;
      const dy = y - from.y;
      samples.push({ x, y, time });
      while (time - samples[0].time > WINDOW_MS && samples.length > 2) samples.shift();
      target = normalize(multiply(turn([-dy, dx, 0], Math.hypot(dx, dy) * DEGREES_PER_PIXEL), target));
      onChange();
    },
    // Speed over the last stretch of the drag, not its last event: one late or doubled
    // pointer event used to decide the whole throw. Measured up to the release, so a hand
    // that stops before letting go puts the cube down.
    release(time) {
      if (!samples) return;
      const recent = samples.filter((sample) => time - sample.time <= WINDOW_MS);
      samples = null;
      if (recent.length > 1 && this.settleSeconds > 0) {
        const seconds = Math.max(8, time - recent[0].time) / 1000;
        this.spin(
          (-(recent.at(-1).y - recent[0].y) * DEGREES_PER_PIXEL) / seconds,
          ((recent.at(-1).x - recent[0].x) * DEGREES_PER_PIXEL) / seconds,
        );
      }
      onChange();
    },
    /** Set the cube turning, in degrees a second about the screen's x and y. */
    spin(x, y) {
      const speed = Math.hypot(x, y);
      const scale = speed > MAX_SPEED ? MAX_SPEED / speed : 1;
      still();
      velocity = [x * scale, y * scale];
      onChange();
    },
    stop() {
      target = shown.turn;
      still();
    },
    zoomBy(factor) {
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor));
      onChange();
    },
    /** Turn to a facets.js view the short way round. Focusing may go past MAX_ZOOM. */
    lookAt(to, toZoom = zoom) {
      easeTo(fromView(to), toZoom);
    },
    level() {
      easeTo(levelled(target), zoom);
    },

    /** Moves `shown` to where it belongs at `now`. True while there is more to come. */
    step(now) {
      if (ease) {
        ease.start ??= now;
        const t = Math.min(1, (now - ease.start) / EASE_MS);
        const eased = 1 - (1 - t) ** 4;
        target = slerp(ease.from, ease.to, eased);
        zoom = ease.fromZoom + (ease.toZoom - ease.fromZoom) * eased;
        if (t === 1) ease = null;
      } else if (velocity[0] || velocity[1]) {
        const seconds = last === null ? 0 : Math.max(0, now - last) / 1000;
        const damping = Math.log(MAX_SPEED / STOP_SPEED) / this.settleSeconds;
        const speed = Math.hypot(...velocity);
        target = normalize(multiply(turn([...velocity, 0], (speed * -Math.expm1(-damping * seconds)) / damping), target));
        velocity = velocity.map((value) => value * Math.exp(-damping * seconds));
        last = now;
        if (Math.hypot(...velocity) <= STOP_SPEED) still();
      }
      shown.turn = target;
      shown.zoom = zoom;
      return Boolean(ease) || velocity[0] !== 0 || velocity[1] !== 0;
    },
  };
}

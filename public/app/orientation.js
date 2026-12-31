// Which way the cube is turned. Input only ever moves a target; step() is called once per
// drawn frame and is the only place that target becomes what is on screen.
//
// The turn is a quaternion in the space CSS uses: x right, y down, z towards the viewer. A
// drag turns the cube about the screen's own axes, so the face under the hand follows the
// hand whichever way up the cube is. Two angles could not do that: past 90 degrees of tilt
// every sideways drag ran backwards.

const DEGREES_PER_PIXEL = 0.28;
// Two ways of coasting, in degrees a second: a throw, and the drift of a cube left alone.
// Each fades from its fastest to its slowest over settleSeconds, then stops.
export const THROW = { top: 540, stop: 2 };
export const DRIFT = { top: 6, stop: 0.01 };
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

/** The view a level cube is seen from: fromView() backwards. */
export function toView(q) {
  const up = rotate(q, [0, -1, 0]);
  return {
    x: (Math.atan2(-up[2], -up[1]) * 180) / Math.PI,
    y: (Math.atan2(rotate(q, [0, 0, 1])[0], rotate(q, [1, 0, 0])[0]) * 180) / Math.PI,
  };
}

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
export function createOrientation({ view = { x: -22, y: 34 }, settleSeconds = 10, easeMs = EASE_MS, onChange = () => {} } = {}) {
  let target = fromView(view);
  let zoom = 1;
  let velocity = [0, 0]; // degrees a second about the screen's x and y
  let coasting = THROW;
  let samples = null; // the drag in progress, or null
  let ease = null;
  let stride = null; // towards or away from a face, on its own clock: a drag does not stop it
  let last = null;
  const shown = { turn: target, zoom, near: 0, push: 0 };
  const progress = (move, now) => {
    move.start ??= now;
    const t = easeMs ? Math.max(0, Math.min(1, (now - move.start) / easeMs)) : 1;
    return 1 - (1 - t) ** 4;
  };

  const still = () => {
    velocity = [0, 0];
    ease = null;
    last = null;
  };
  const easeTo = (to) => {
    still();
    samples = null;
    ease = { from: shown.turn, to };
    onChange();
  };

  return {
    /** What step() last put on screen. */
    shown,
    settleSeconds,
    /** Holds a coasting cube where it is until this is false again. */
    paused: false,
    /** Where it is turned to, or on its way to. */
    get turn() {
      return ease ? ease.to : target;
    },
    get zoom() {
      return zoom;
    },
    get coasting() {
      return velocity[0] !== 0 || velocity[1] !== 0;
    },

    // Also how a second finger joins: grab again at the midpoint of the pair.
    grab(x, y, time) {
      // Caught halfway to a face, it stops where it is seen and not where it was heading.
      if (ease) target = shown.turn;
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
      const end = samples.at(-1);
      // A page that is struggling hears from the hand less often than the window is long.
      const start = samples.find((sample) => sample !== end && time - sample.time <= WINDOW_MS) ?? samples.at(-2);
      samples = null;
      if (start && time - end.time <= WINDOW_MS) {
        const seconds = Math.max(8, time - start.time) / 1000;
        this.spin((-(end.y - start.y) * DEGREES_PER_PIXEL) / seconds, ((end.x - start.x) * DEGREES_PER_PIXEL) / seconds);
      }
      onChange();
    },
    /** Set the cube turning, in degrees a second about the screen's x and y. */
    spin(x, y, kind = THROW) {
      const speed = Math.hypot(x, y);
      const scale = speed > kind.top ? kind.top / speed : 1;
      ease = null;
      if (!this.coasting) last = null; // or one spun again every frame would never get going
      coasting = kind;
      velocity = [x * scale, y * scale];
      onChange();
    },
    /** A push from a passing pointer. It adds to a drift, and never interrupts anything else. */
    nudge(x, y) {
      if (ease || samples || (this.coasting && coasting === THROW)) return;
      this.spin(velocity[0] + x, velocity[1] + y, DRIFT);
    },
    stop() {
      if (ease) target = shown.turn;
      samples = null;
      still();
    },
    zoomBy(factor) {
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor));
      onChange();
    },
    /** Turn to a facets.js view the short way round. */
    lookAt(to) {
      easeTo(fromView(to));
    },
    level() {
      easeTo(levelled(target));
    },
    /** Step up to a face (near 1) or away (near 0). `push` is how far back the cube goes. */
    approach(near, push) {
      stride = { from: [shown.near, shown.push], to: [near, push] };
      onChange();
    },

    /** Moves `shown` to where it belongs at `now`. True while there is more to come. */
    step(now) {
      if (ease) {
        const eased = progress(ease, now);
        target = slerp(ease.from, ease.to, eased);
        if (eased === 1) ease = null;
      } else if (!this.settleSeconds) {
        still();
      } else if (this.paused) {
        last = null;
      } else if (this.coasting) {
        const seconds = last === null ? 0 : Math.max(0, now - last) / 1000;
        const damping = Math.log(coasting.top / coasting.stop) / this.settleSeconds;
        const speed = Math.hypot(...velocity);
        target = normalize(multiply(turn([...velocity, 0], (speed * -Math.expm1(-damping * seconds)) / damping), target));
        velocity = velocity.map((value) => value * Math.exp(-damping * seconds));
        last = now;
        if (Math.hypot(...velocity) <= coasting.stop) still();
      }
      if (stride) {
        const eased = progress(stride, now);
        [shown.near, shown.push] = stride.from.map((from, i) => from * (1 - eased) + stride.to[i] * eased);
        if (eased === 1) stride = null;
      }
      shown.turn = target;
      shown.zoom = zoom;
      return Boolean(ease || stride) || (this.coasting && !this.paused);
    },
  };
}

// The cube is drawn twice over the same spot: a canvas paints it, and the panels laid on top
// are glass that holds what has to be real, which is the labels, the buttons and the face in
// use. This is what keeps the two in line. Both are placed from one pose, in one frame.
//
// Where there is no WebGL2 there is no canvas, and `stage.plain` is true. The panels then
// paint themselves and every terminal opens in its own, as the one in use always does.
// promo/ films the page that way.

import { createCubeCanvas } from './cube-canvas.js';
import { drumScale, FACETS, faceLight } from './facets.js';

let rig = null;
let engine = null;
let frame = 0;
let motion = () => ({ turn: [0, 0, 0, 1], zoom: 1, near: 0, push: 0 });
let layout = { cube: 0, rest: 1, lit: [0, 0, 0], shade: [0, 0, 0] };
let facing = [0, 0, 0, 1];
let fit = () => {};

export const stage = {
  plain: true,

  /** Puts the canvas behind the panels. `font` and `cursor` are the terminals' own. */
  mount(element, { font, cursor }) {
    rig = element;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    rig.before(canvas);
    measure();
    engine = createCubeCanvas({
      canvas,
      font,
      colours: { cursor, glass: variable('--glass') },
      pose: place,
      shell: (facet) => {
        const light = faceLight(facet, facing);
        return layout.shade.map((value, i) => value + (layout.lit[i] - value) * light);
      },
      onMetrics: refit,
    });
    stage.plain = engine === null;
    if (stage.plain) canvas.remove();
    rig.classList.toggle('is-plain', stage.plain);
    new ResizeObserver(() => {
      refit();
      stage.request();
    }).observe(rig);
    // The opacity setting is a property on the rig, and nothing else says it has moved.
    let opacity = faceOpacity();
    new MutationObserver(() => {
      if (opacity === (opacity = faceOpacity())) return;
      stage.request();
    }).observe(rig, { attributeFilter: ['style'] });
  },

  /** The panels were rebuilt: every face starts empty. */
  setFacets: () => engine?.setFacets(FACETS),
  /** What the canvas paints on a face; see setFace() in cube-canvas.js. */
  setFace: (face, content) => engine?.setFace(face, content),
  /** Called when there is a new size to fit terminals to. */
  onFit(callback) {
    fit = callback;
  },
  /** step(now) moves the cube and answers { turn, zoom, near, push, more }. */
  onFrame(step) {
    motion = step;
  },
  request() {
    if (engine) engine.request();
    else if (rig && !frame) {
      frame = requestAnimationFrame((now) => {
        frame = 0;
        if (place(now).more) stage.request();
      });
    }
  },
};

const variable = (name) => getComputedStyle(rig).getPropertyValue(name).trim();
const faceOpacity = () => Number(rig.style.getPropertyValue('--face-opacity') || 1);
const channels = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);

function measure() {
  layout = {
    cube: rig.offsetWidth,
    rest: Number(variable('--rest')),
    lit: channels(variable('--face-lit')),
    shade: channels(variable('--face-shade')),
  };
}

function refit() {
  measure();
  fit();
}

function place(now) {
  const { turn, zoom, near, push, more } = motion(now);
  const { cube, rest } = layout;
  const away = rest * drumScale(FACETS.length) * zoom;
  // Pushed back by its own depth, the face in use lies in the plane of the screen, where
  // perspective neither grows nor shrinks it: crisp text, and a click lands on its cell.
  const scale = away + (1 - away) * near;
  const [x, y, z, w] = turn;
  rig.style.transform = `translateZ(${-push * cube}px) rotate3d(${x}, ${y}, ${z}, ${2 * Math.atan2(Math.hypot(x, y, z), w)}rad) scale3d(${scale}, ${scale}, ${scale})`;
  facing = turn;
  return { turn, scale, push: push * cube, cube, opacity: faceOpacity(), more };
}

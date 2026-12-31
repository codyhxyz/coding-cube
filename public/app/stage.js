// Puts the canvas the terminals' text is drawn on over the panels it belongs to, and keeps
// the two together. The rig's own style is the only record of where the cube is: whatever
// moves the rig, the text is drawn again before the browser paints that frame.
//
// `plain` is true where there is no canvas to draw on: no WebGL2, or a GPU that has been
// taken away. `through` is true while the faces can be seen through, when a face's text has to
// go between other panels and not over them all. Either way every terminal has to be shown in
// its own panel, and onChange() says when either has changed.

import { createCubeCanvas } from './cube-canvas.js';
import { drumScale, FACETS } from './facets.js';
import { fromView } from './prism.js';

export function createStage({ rig, font, cursor, onFit, onChange }) {
  const viewport = rig.parentElement;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  let layout;

  const measure = () => {
    const room = viewport.getBoundingClientRect();
    const { perspective, perspectiveOrigin } = getComputedStyle(viewport);
    // The whole window, not just the room: a cube brought closer reaches under the masthead.
    Object.assign(canvas.style, { left: `${-room.left}px`, top: `${-room.top}px`, width: `${innerWidth}px`, height: `${innerHeight}px` });
    layout = {
      side: Number.parseFloat(getComputedStyle(rig).width),
      middle: room.top + room.height / 2,
      vanishing: room.top + Number.parseFloat(perspectiveOrigin.split(' ')[1]),
      perspective: Number.parseFloat(perspective),
    };
  };
  const read = (name, otherwise) => Number.parseFloat(rig.style.getPropertyValue(name) || otherwise);

  rig.after(canvas);
  measure();
  const engine = createCubeCanvas({
    canvas,
    font,
    cursor,
    pose: () => {
      const scale = drumScale(FACETS.length) * read('--scale', 1);
      return {
        ...layout,
        turn: fromView({ x: read('--rx', 0), y: read('--ry', 0) }),
        scale,
        cube: layout.side * scale,
      };
    },
    onMetrics: onFit,
    onLost: (plain) => change({ plain }),
  });
  const stage = {
    plain: engine === null,
    through: read('--face-opacity', 1) < 1,
    /** The panels were built again: every face starts empty. */
    setFacets: () => engine?.setFacets(FACETS),
    /** What the canvas shows on a face; see setFace() in cube-canvas.js. */
    setFace: (face, content) => engine?.setFace(face, content),
  };

  const mark = () => rig.classList.toggle('is-painted', !stage.plain && !stage.through);
  function change(now) {
    Object.assign(stage, now);
    mark();
    onChange();
    onFit();
  }

  mark();
  if (engine) {
    new MutationObserver(() => {
      const through = read('--face-opacity', 1) < 1;
      if (through !== stage.through) change({ through });
      engine.draw();
    }).observe(rig, { attributeFilter: ['style'] });
  } else canvas.remove();
  const resized = new ResizeObserver(() => {
    measure();
    if (engine) engine.resize();
    else onFit();
  });
  resized.observe(viewport);
  resized.observe(rig);
  return stage;
}

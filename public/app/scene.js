// Draws everything around the terminals. The cube's pose is read from the rig's own --rx, --ry
// and --scale, which is what the stylesheet turns it by, so the two cannot disagree. Whoever
// changes them dispatches `pose` on the rig.
import { FACETS } from './facets.js';
import { createLines } from './lines.js';
import { currentLook, onLook } from './looks.js';
import { createRoom, shades } from './room.js';
import { solid, turner } from './solid.js';

export function createScene({ rig, viewport, names, net, room: roomCanvas, lines: linesCanvas, needsScreens }) {
  const lines = createLines(linesCanvas);
  const room = createRoom(roomCanvas, () => { needsScreens(); soon(); });
  const waiting = new Set();
  let hovered = null;
  let queued = 0;

  function draw() {
    cancelAnimationFrame(queued);
    queued = 0;
    const look = currentLook();
    const value = (name) => Number.parseFloat(rig.style.getPropertyValue(name));
    const pose = { cube: rig.offsetWidth, rx: value('--rx'), ry: value('--ry'), scale: value('--scale') };
    if (!pose.cube || Number.isNaN(pose.rx)) return;
    const shape = solid(pose);
    const box = viewport.getBoundingClientRect();
    const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };

    lines(shape, centre, {
      waiting,
      hovered,
      ink: getComputedStyle(linesCanvas).color,
      drawn: look.id === 'hairline',
      names: [...names.querySelectorAll('.port-button')],
    });
    if (look.id === 'graphite') {
      for (const { face, shade } of shades(shape)) panel(face).style.setProperty('--shade', shade);
    }
    if (look.id === 'graphite' || look.id === 'clear') {
      const reading = Boolean(rig.querySelector('.is-focused'));
      room.draw(look.id, shape, centre, { waiting, reading, places: look.id === 'clear' ? places(pose, shape.size) : null });
    }
  }

  const soon = () => { queued ||= requestAnimationFrame(draw); };
  const panel = (face) => rig.querySelector(`[data-face="${face}"]`);

  // Which way each face's words run, and where on the face they are.
  function places(pose, size) {
    const turn = turner(pose.rx, pose.ry);
    return new Map(FACETS.map((facet) => {
      const element = panel(facet.face);
      const words = element.querySelector('.xterm-screen');
      const a = (facet.angle * Math.PI) / 180;
      const long = size * element.offsetWidth / pose.cube;
      const scale = (axis) => turn(axis).map((each) => each * long);
      let [x, y] = [0, 0];
      for (let each = words; each && each !== element; each = each.offsetParent) {
        x += each.offsetLeft;
        y += each.offsetTop;
      }
      return [facet.face, {
        across: scale(facet.cap ? [1, 0, 0] : [Math.cos(a), 0, -Math.sin(a)]),
        down: scale(facet.cap ? [0, 0, Math.sin(a)] : [0, 1, 0]),
        rect: [x, y, words?.offsetWidth || 1, words?.offsetHeight || 1].map((each) => each / element.offsetWidth),
      }];
    }));
  }

  rig.addEventListener('pose', draw);
  new ResizeObserver(soon).observe(viewport);
  new ResizeObserver(soon).observe(rig);
  window.addEventListener('resize', soon);
  const point = (event) => {
    const button = event.target.closest?.('button');
    const next = button ? Number(button.dataset.face) : null;
    if (next === hovered) return;
    hovered = next;
    soon();
  };
  for (const list of [names, net]) {
    for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
      list.addEventListener(type, (event) => point(/out$/.test(type) ? { target: {} } : event));
    }
  }
  onLook((look) => {
    if (look.id === 'clear') needsScreens();
    soon();
  });
  // Names are laid out by their width, which is not known until their typeface is here.
  document.fonts.addEventListener('loadingdone', soon);

  return {
    draw: soon,
    /** A terminal has just drawn itself. Only glass shows one face through another. */
    painted(face, canvas) {
      if (currentLook().id !== 'clear') return;
      room.screen(face, canvas);
      soon();
    },
    setWaiting(faces) {
      waiting.clear();
      for (const face of faces) waiting.add(face);
      soon();
    },
  };
}

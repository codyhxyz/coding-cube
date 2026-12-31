import { capClipPath, capPadding, capSize, FACETS, faceLight, frontFace } from './facets.js';
import { levelled, toView } from './orientation.js';
import { stage } from './stage.js';
import { TERMINAL_FONT, TERMINAL_THEME } from './terminals.js';

// The panels of the cube, and the cube unfolded. Both are the same faces in the same places,
// so both are built from FACETS and both are updated here. stage.js paints behind the panels.
export function createCubeView({ rig, net, shadow, onPick, onStepBack }) {
  let panels = new Map();
  let cells = new Map();
  let front = null;
  stage.mount(rig, { font: TERMINAL_FONT, cursor: TERMINAL_THEME.cursor });

  // The prism's shape is data: styles.css owns the transforms and each panel carries only
  // its own angle, so the same rules draw a cube and a ten-face drum.
  function build() {
    const count = FACETS.length;
    const sides = FACETS.filter((facet) => !facet.cap).length;
    for (const element of [rig, net, shadow]) element.style.setProperty('--sides', String(sides));
    // Null at six faces, so the cube's caps stay exact squares rather than a clip that
    // happens to trace one.
    setOrClear(rig, '--cap-size', capSize(count));
    setOrClear(rig, '--cap-padding', capPadding(count));
    front = null;
    panels = new Map(FACETS.map((facet) => [facet.face, panel(facet, count)]));
    cells = new Map(FACETS.map((facet) => [facet.face, cell(facet, sides)]));
    rig.replaceChildren(...panels.values());
    net.replaceChildren(...cells.values());
    stage.setFacets();
  }

  function panel(facet, count) {
    const element = document.createElement('article');
    element.className = `panel panel--${facet.cap ? 'cap' : 'side'}`;
    element.dataset.face = String(facet.face);
    element.style.setProperty('--panel-angle', `${facet.angle}deg`);
    // Per panel, not per rig: the two caps look at the drum from opposite sides, so at
    // an odd side count their polygons are mirror images rather than the same shape.
    if (facet.cap) setOrClear(element, '--cap-clip', capClipPath(count, facet.angle));
    element.setAttribute('aria-label', `${facet.name}, ${facet.place}`);
    // TerminalFleet.start() finds its host element by the terminal-N id and no other way.
    element.innerHTML = `
      <header>
        <strong>${facet.face + 1}</strong>
        <span class="trouble" hidden>Not connected</span>
        <button type="button" class="step-back">Step back <kbd class="on-fine">⇧Esc</kbd></button>
      </header>
      <div class="terminal-surface" id="terminal-${facet.face}"></div>`;
    element.querySelector('.step-back').addEventListener('click', onStepBack);
    return element;
  }

  function cell(facet, sides) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = String(facet.face + 1);
    button.setAttribute('aria-label', `${facet.name}, ${facet.place}`);
    button.setAttribute('aria-pressed', 'false');
    // The front sits second in the row, with the caps folded out above and below it.
    button.style.gridArea = facet.cap
      ? `${facet.angle > 0 ? 1 : 3} / 2`
      : `2 / ${((facet.ring + 1) % sides) + 1}`;
    button.addEventListener('click', () => onPick(facet.face));
    return button;
  }

  return {
    build,
    /** Follows the cube to where it has turned. */
    turn(rotation) {
      shadow.style.setProperty('--ry', `${toView(levelled(rotation)).y}deg`);
      if (stage.plain) for (const facet of FACETS) panels.get(facet.face)?.style.setProperty('--lit', faceLight(facet, rotation).toFixed(3));
      const next = frontFace(rotation);
      if (next === front) return;
      cells.get(front)?.classList.remove('is-front');
      cells.get(next)?.classList.add('is-front');
      front = next;
    },
    focus(face) {
      for (const [at, button] of cells) button.setAttribute('aria-pressed', String(at === face));
    },
    live(face, printing) {
      cells.get(face)?.classList.toggle('is-live', printing);
    },
    trouble(face, reason) {
      const element = panels.get(face)?.querySelector('.trouble');
      if (element) element.hidden = !reason;
      cells.get(face)?.classList.toggle('is-lost', Boolean(reason));
    },
  };
}

function setOrClear(element, property, value) {
  if (value === null) element.style.removeProperty(property);
  else element.style.setProperty(property, value);
}

import { isPageActive, onPageActivity } from './activity.js';
import { FACETS } from './facets.js';
import { createOrientation, DRIFT, levelled, toView } from './orientation.js';
import { facetDepth } from './prism.js';
import { stage } from './stage.js';

export const SETTLE_SECONDS = 10;
export const MAX_SETTLE_SECONDS = 300;
// How far the cube turns when you step back from a face: enough to see it is a cube, with
// the face you left still the one in front.
const STEP_BACK = { x: -22, y: 34 };
// How the cube is already turning when somebody arrives, in degrees a second.
const ADRIFT = [3.6, 4.8];

export function momentumDuration(sliderValue) {
  const position = clamp(Number(sliderValue), 0, 100) / 100;
  return MAX_SETTLE_SECONDS * position / (9 - 8 * position);
}

export function momentumSliderValue(seconds) {
  const duration = clamp(Number(seconds), 0, MAX_SETTLE_SECONDS) / MAX_SETTLE_SECONDS;
  return 900 * duration / (1 + 8 * duration);
}

// What a hand, a pointer or a key means to the cube. How it moves is orientation.js's.
export class SpaceController {
  constructor({ viewport, rig, onFocus, onMove, onRelease } = {}) {
    this.viewport = viewport;
    this.rig = rig;
    this.onFocus = onFocus || (() => {});
    this.onMove = onMove || (() => {});
    this.onRelease = onRelease || (() => {});
    this.focused = null;
    this.drag = null;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.zeroGravity = !still;
    this.orientation = createOrientation({
      view: STEP_BACK,
      settleSeconds: SETTLE_SECONDS,
      ...(still && { easeMs: 0 }),
      onChange: () => stage.request(),
    });
    this.orientation.paused = !isPageActive();
  }

  /** Which way the cube is turned, or is turning to: a quaternion, for facets.js to read. */
  get rotation() {
    return this.orientation.turn;
  }

  get zoom() {
    return this.orientation.zoom;
  }

  get settleSeconds() {
    return this.orientation.settleSeconds;
  }

  bind() {
    stage.onFrame((now) => this.#frame(now));
    stage.request();

    this.viewport.addEventListener('pointerdown', (event) => this.#pointerDown(event));
    this.viewport.addEventListener('pointermove', (event) => this.#pointerMove(event));
    this.viewport.addEventListener('pointerup', (event) => this.#pointerUp(event));
    this.viewport.addEventListener('pointercancel', (event) => this.#pointerUp(event));
    this.viewport.addEventListener('wheel', (event) => this.#wheel(event), { passive: false });

    onPageActivity((active) => this.#setWindowActive(active));
    // Shift+Escape, not Escape: a focused face is a live terminal, and Escape belongs to
    // what runs in it — Herdr's menus, an agent's interrupt, vim. Taking it here left all
    // of them unable to hear the key.
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !event.shiftKey || this.focused === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.stepBack();
    }, true);

    this.#drift();
  }

  setMomentumDuration(seconds) {
    this.orientation.settleSeconds = clamp(Number(seconds), 0, MAX_SETTLE_SECONDS);
    if (!this.settleSeconds) this.orientation.stop();
    else if (!this.orientation.coasting) this.#drift();
  }

  setZeroGravity(enabled) {
    this.zeroGravity = enabled;
    if (enabled) this.#drift();
    else this.orientation.stop();
  }

  focus(face) {
    const facet = FACETS.find((item) => item.face === face);
    if (!facet) return;
    this.focused = face;
    this.#markPanels();
    this.orientation.lookAt(facet.view);
    this.orientation.approach(1, facetDepth(facet, FACETS.length));
    this.onFocus(face);
  }

  release() {
    this.focused = null;
    this.#markPanels();
    this.orientation.approach(0, 0);
    this.onRelease();
  }

  /** Leaves a face and swings the cube round far enough to be a cube again. */
  stepBack() {
    const facet = FACETS.find((item) => item.face === this.focused);
    if (!facet) return;
    this.release();
    // A cap is looked at along the axis, so stepping back from it is tipping it away.
    this.orientation.lookAt({ x: facet.cap ? facet.view.x * 0.6 : STEP_BACK.x, y: facet.view.y + STEP_BACK.y });
  }

  /** Turns the cube by whole steps, for the arrow keys. It comes out level. */
  turnBy(x, y) {
    if (this.focused !== null || this.drag) return;
    const view = toView(levelled(this.rotation));
    // As far as looking straight down on it: any further is upside down, and level is not.
    this.orientation.lookAt({ x: clamp(view.x + x, -90, 90), y: view.y + y });
  }

  dragInput({ type, id = 'hand', x = 0, y = 0, time = performance.now(), panelFace: startFace = null } = {}) {
    if (type === 'start') {
      if (this.drag) {
        if (this.drag.second || this.drag.id === id || typeof this.drag.id !== typeof id) return false;
        this.drag.second = { id, x, y };
        this.drag.moved = true;
        this.drag.panelFace = null;
        this.#grab(time);
        return true;
      }
      this.drag = { id, x, y, distance: 0, moved: false, panelFace: startFace, second: null };
      this.#grab(time);
      document.body.classList.add('is-dragging');
      return true;
    }

    if (!this.drag || (this.drag.id !== id && this.drag.second?.id !== id)) return false;

    if (type === 'move') {
      const input = this.drag.id === id ? this.drag : this.drag.second;
      const previous = inputPair(this.drag);
      input.x = x;
      input.y = y;
      const next = inputPair(this.drag);
      if (previous.span > 1) this.orientation.zoomBy(next.span / previous.span);
      this.drag.distance += Math.hypot(next.x - previous.x, next.y - previous.y) + Math.abs(next.span - previous.span);
      if (this.drag.distance > 4) this.drag.moved = true;
      if (this.focused !== null) this.release();
      this.orientation.drag(next.x, next.y, time);
      return true;
    }

    if (type !== 'end' && type !== 'cancel') return false;
    if (this.drag.second) {
      if (this.drag.id === id) Object.assign(this.drag, this.drag.second);
      this.drag.second = null;
      this.#grab(time);
      return true;
    }

    const { moved, panelFace } = this.drag;
    this.drag = null;
    document.body.classList.remove('is-dragging');

    if (type === 'end' && !moved && panelFace !== null) this.focus(panelFace);
    // Tapping away is the touch equivalent of Shift+Escape, which phones do not have.
    else if (type === 'end' && !moved && this.focused !== null) this.stepBack();
    else if (type === 'end' && this.zeroGravity) this.orientation.release(time);
    else this.orientation.stop();
    stage.request();
    return true;
  }

  // One hand, or the point between two: a second one joining or leaving takes hold afresh.
  #grab(time) {
    const { x, y } = inputPair(this.drag);
    this.orientation.grab(x, y, time);
  }

  #drift() {
    if (this.zeroGravity && this.settleSeconds && this.focused === null) this.orientation.spin(...ADRIFT, DRIFT);
  }

  #pointerDown(event) {
    if (event.target.closest?.('a, button, input, select, textarea')) return;
    const terminal = event.target.closest?.('.terminal-surface');
    const panel = event.target.closest?.('.panel');
    // A focused terminal is always live now, so it owns its own pointer input —
    // dragging inside it selects text instead of rotating the cube.
    if (terminal && Number(panel?.dataset.face) === this.focused) return;
    if (!this.dragInput({
      type: 'start',
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      panelFace: panel ? Number(panel.dataset.face) : null,
    })) return;
    this.viewport.setPointerCapture(event.pointerId);
  }

  #pointerMove(event) {
    if (!this.drag) {
      // movementX/Y is only populated for a mouse; touch would feed it undefined.
      if (this.zeroGravity && this.settleSeconds && this.focused === null && event.pointerType === 'mouse') {
        this.orientation.nudge(-event.movementY * 0.008, event.movementX * 0.008);
      }
      return;
    }
    this.dragInput({ type: 'move', id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp });
  }

  #pointerUp(event) {
    this.dragInput({
      type: event.type === 'pointercancel' ? 'cancel' : 'end',
      id: event.pointerId,
      time: event.timeStamp,
    });
  }

  #wheel(event) {
    if (this.focused !== null) return;
    event.preventDefault();
    this.orientation.zoomBy(1 - event.deltaY * 0.0012 / this.zoom);
  }

  #setWindowActive(active) {
    this.orientation.paused = !active;
    if (!active && this.drag) {
      const ids = [this.drag.id, this.drag.second?.id].filter((id) => id !== undefined);
      for (const id of ids) {
        if (typeof id === 'number' && this.viewport.hasPointerCapture(id)) this.viewport.releasePointerCapture(id);
        this.dragInput({ type: 'cancel', id });
      }
    }
    stage.request();
  }

  #markPanels() {
    this.rig.querySelectorAll('.panel').forEach((panel) => {
      panel.classList.toggle('is-focused', Number(panel.dataset.face) === this.focused);
    });
  }

  #frame(now) {
    const more = this.orientation.step(now);
    this.rig.classList.toggle('is-moving', more || this.drag !== null);
    this.onMove(this.orientation.shown.turn);
    return { ...this.orientation.shown, more };
  }
}

function inputPair({ x, y, second }) {
  if (!second) return { x, y, span: 0 };
  return { x: (x + second.x) / 2, y: (y + second.y) / 2, span: Math.hypot(x - second.x, y - second.y) };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

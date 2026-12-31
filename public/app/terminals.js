import { AttachAddon } from '/vendor/addon-attach.mjs';
import { isPageActive } from './activity.js';
import { createOriginTransport } from './transport.js';
import { accessoryKeyInput, commandKeyInput, commandPromptDirection, ctrlCode, promptLine } from './terminal-keys.js';
import { createLocalShell } from './local-shell.js';
import { WebglAddon } from '/vendor/addon-webgl.mjs';
import { Terminal } from '/vendor/xterm.mjs';
import { xtermSource } from './cells.js';
import { cellSize } from './cube-canvas.js';
import { FACETS } from './facets.js';
import { createStage } from './stage.js';

const FONT = {
  family: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  size: 12,
  lineHeight: 1.12,
};
const SCROLLBAR = 14; // xterm lays it over the last of the width

// One canvas shows the text of every face, read from its terminal's buffer (stage.js). Only
// the face in use is opened as a real xterm, in its panel under its place on the canvas, and
// it is hidden again on the way out. So a face at rest costs the page no elements, no WebGL
// context and no layer, however many of them there are.
export class TerminalFleet {
  // The transport is what a face is actually plugged into: today's loopback/Tailscale
  // WebSocket, or an AgentCore shell. It owns opening a face and encoding a resize,
  // which is the whole difference between the two.
  constructor({ slot = 0, onConnection = () => {}, onCtrlChange = () => {}, commands = {}, transport } = {}) {
    this.slot = slot;
    this.transport = transport || createOriginTransport();
    this.entries = new Map();
    this.onConnection = onConnection;
    this.onCtrlChange = onCtrlChange;
    this.commands = commands;
    this.focusedFace = null;
    this.ctrlArmed = false;
    this.openCount = 0;
    this.started = false;
    // Terminals exist from the first paint; a computer only replaces what is
    // running in them. There is no state in which you cannot type.
    this.attached = false;
  }

  // Called once a host is reachable; until then every face runs the local shell.
  attach() {
    this.attached = true;
    for (const entry of this.entries.values()) {
      if (!entry.ws && isPageActive()) this.#connect(entry);
    }
  }

  // Switching computers swaps what the six faces are plugged into. The old transport's
  // sockets must close before the new one opens on the same faces, or a stale AgentCore
  // shell keeps replaying into a terminal that now belongs to somewhere else.
  setTransport(transport) {
    if (!transport || transport === this.transport) return;
    if (this.attached) this.detach();
    this.transport = transport;
  }

  detach() {
    this.attached = false;
    for (const entry of this.entries.values()) {
      const ws = entry.ws;
      entry.ws = null;
      ws?.close();
      this.#openLocalShell(entry);
    }
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.stage ??= createStage({
      rig: document.getElementById('rig'),
      font: FONT,
      cursor: '#64c7e8',
      onFit: () => this.fitAll(),
      onChange: () => this.#settle(),
    });
    this.stage.setFacets();
    for (const facet of FACETS) {
      const host = document.getElementById(`terminal-${facet.face}`);
      const theme = terminalTheme(facet);
      const term = new Terminal({
        cursorBlink: true,
        convertEol: true,
        scrollback: 5000,
        fontFamily: FONT.family,
        fontSize: FONT.size,
        lineHeight: FONT.lineHeight,
        allowTransparency: true,
        theme,
      });

      const prompts = new Set();
      // ponytail: Herdr exposes no prompt marks; track submissions from this page until it does.
      term.onData((data) => {
        if ((!data.includes('\r') && !data.includes('\n')) || term.buffer.active.type !== 'normal') return;
        const marker = term.registerMarker();
        if (!marker) return;
        prompts.add(marker);
        marker.onDispose(() => prompts.delete(marker));
      });
      term.attachCustomKeyEventHandler((event) => {
        if (event.type !== 'keydown') return true;
        const input = commandKeyInput(event);
        const promptDirection = commandPromptDirection(event);
        if (!input && !promptDirection) return true;
        event.preventDefault();
        event.stopPropagation();
        if (input) term.input(input);
        else jumpPrompt(term, prompts, promptDirection);
        return false;
      });

      // To xterm a transparent background is black that is not there.
      const source = xtermSource(term, { ...theme, background: '#000000' });
      const entry = { facet, host, term, source, webgl: null, drawn: null, inUse: false, ws: null, failures: 0, openedAt: 0, shell: null };
      this.entries.set(facet.face, entry);
      if (this.stage.plain) this.#open(entry);
      this.#fit(entry);
      if (this.attached && isPageActive()) this.#connect(entry);
      else this.#openLocalShell(entry);
    }
    this.#settle();
  }

  focus(face) {
    const entry = this.entries.get(face);
    if (!entry) return;
    this.entries.get(this.focusedFace)?.term.blur();
    this.focusedFace = face;
    this.#open(entry);
    // Synchronous, inside the tap gesture: iOS only raises the soft keyboard
    // for a focus() that still carries user activation.
    entry.term.focus();
    this.#settle();
    setTimeout(() => {
      if (this.focusedFace !== face) return;
      this.#fit(entry);
      entry.term.focus();
    }, 180);
  }

  blur() {
    this.entries.get(this.focusedFace)?.term.blur();
    this.focusedFace = null;
    this.#settle();
    this.setCtrlArmed(false);
  }

  /** The faces changed. Whatever runs behind each one goes on running, and attaching again
      replays its screen. */
  rebuild() {
    const wasAttached = this.attached;
    // detach() clears entry.ws before closing, so no close handler takes this for a lost
    // connection and reopens it into a terminal that is about to be thrown away.
    this.detach();
    for (const entry of this.entries.values()) {
      this.#putDown(entry);
      entry.shell?.dispose();
      entry.source.dispose();
      entry.term.dispose();
    }
    this.entries.clear();
    this.openCount = 0;
    this.focusedFace = null;
    this.started = false;
    this.start();
    if (wasAttached) this.attach();
  }

  sendKey(name) {
    const entry = this.entries.get(this.focusedFace);
    if (!entry) return;
    const sequence = accessoryKeyInput(name, { applicationCursorKeys: entry.term.modes.applicationCursorKeysMode });
    if (sequence) entry.term.input(sequence);
  }

  paste(text) {
    if (text) this.entries.get(this.focusedFace)?.term.paste(text);
  }

  setCtrlArmed(armed) {
    this.ctrlArmed = armed;
    this.onCtrlChange(armed);
  }

  retryNow() {
    if (!this.attached) return;
    for (const entry of this.entries.values()) {
      if (!entry.ws) {
        entry.failures = 0;
        this.#connect(entry);
      }
    }
  }

  fitAll() {
    for (const entry of this.entries.values()) this.#fit(entry);
  }

  setWindowActive(active) {
    for (const entry of this.entries.values()) {
      entry.term.options.cursorBlink = active;
      if (this.attached && active && !entry.ws) this.#connect(entry);
    }
  }

  // Laid out from the panel, open or not, so that the canvas and a real xterm put every
  // character in the same place. Computed styles, because offsetLeft and the like are
  // rounded, and a rounded origin is text that jumps when the one takes over from the other.
  #fit(entry) {
    const { host, term } = entry;
    const [surface, panel] = [getComputedStyle(host), getComputedStyle(host.parentElement)];
    const sum = (style, ...properties) => properties.reduce((total, property) => total + Number.parseFloat(style[property]), 0);
    const snap = (value) => Math.round(value * devicePixelRatio) / devicePixelRatio;
    const x = sum(panel, 'borderLeftWidth', 'paddingLeft');
    const y = sum(panel, 'borderTopWidth', 'paddingTop', 'gridTemplateRows', 'rowGap');
    const [width, height] = [sum(surface, 'width'), sum(surface, 'height')];
    const border = sum(surface, 'borderLeftWidth');
    entry.glass = { x: x + border, y: y + border, width: width - 2 * border, height: height - 2 * border };
    entry.at = { x: snap(x + border + sum(surface, 'paddingLeft')), y: snap(y + border + sum(surface, 'paddingTop')) };
    // What xterm's own fit addon makes of it, padding and all. The size of a cell is private,
    // and xterm's plain renderer, unlike its WebGL one, does not round it to whole pixels.
    const cell = this.stage.plain ? term._core._renderService.dimensions.css.cell : cellSize(FONT);
    const cols = Math.max(2, Math.floor((width - SCROLLBAR) / cell.width));
    const rows = Math.max(1, Math.floor(height / cell.height));
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
    this.#sendSize(entry);
    this.#paint(entry);
  }

  #paint({ facet, host, glass, at, source, inUse }) {
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(host.parentElement);
    const reach = outlineStyle === 'none' ? 0 : Number.parseFloat(outlineWidth) + Number.parseFloat(outlineOffset);
    this.stage.setFace(facet.face, { glass, reach, grids: inUse ? [] : [{ source, ...at }] });
  }

  // Which terminals are shown in their panels, and which by the canvas.
  #settle() {
    for (const entry of this.entries.values()) {
      if (this.stage.plain || this.stage.through || entry.facet.face === this.focusedFace) {
        this.#open(entry);
        this.#pickUp(entry);
      } else this.#putDown(entry);
    }
  }

  #open({ term, host }) {
    if (term.element) return;
    term.open(host);
    unscalePointer(host);
    this.#armStickyCtrl(term);
  }

  // The canvas keeps the text until xterm has drawn its own, so there is no gap between.
  #pickUp(entry) {
    const { term, facet } = entry;
    if (this.stage.plain || entry.drawn) return;
    entry.drawn = term.onRender(() => {
      entry.drawn.dispose();
      entry.inUse = true;
      this.#paint(entry);
    });
    this.#paint(entry);
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
      entry.webgl = webgl;
    } catch (error) {
      console.warn(`WebGL renderer unavailable for ${facet.name}; using xterm fallback`, error);
    }
  }

  #putDown(entry) {
    if (!entry.drawn) return;
    entry.drawn.dispose();
    if (entry.webgl) {
      // The addon leaves its context for the garbage collector. A browser allows sixteen, and
      // takes the oldest when there are more, which is the one all the other faces are on.
      const canvases = [...entry.term.element.querySelectorAll('canvas')];
      entry.webgl.dispose();
      for (const canvas of canvases) canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    }
    [entry.drawn, entry.webgl] = [null, null];
    entry.inUse = false;
    this.#paint(entry);
  }

  // A soft keyboard has no Ctrl, so the accessory row arms it and the next
  // character is transformed before xterm sees it.
  #armStickyCtrl(term) {
    const intercept = (character) => {
      if (!this.ctrlArmed) return undefined;
      const code = ctrlCode(character);
      if (!code) return undefined;
      term.input(code);
      this.setCtrlArmed(false);
      return true;
    };

    term.textarea?.addEventListener('keydown', (event) => {
      if (event.key?.length !== 1 || !intercept(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    // Android IMEs report `Unidentified` on keydown; beforeinput carries the character.
    term.textarea?.addEventListener('beforeinput', (event) => {
      if (event.inputType !== 'insertText' || !intercept(event.data)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  #openLocalShell(entry) {
    if (entry.shell) return;
    entry.term.write('\x1b[2J\x1b[H');
    entry.shell = createLocalShell({ term: entry.term, facet: entry.facet, commands: this.commands });
  }

  #closeLocalShell(entry) {
    entry.shell?.dispose();
    entry.shell = null;
  }

  #connect(entry) {
    const ws = this.transport.openTerminal(entry.facet.face, this.slot);
    let attach;
    let counted = false;
    entry.ws = ws;

    ws.addEventListener('open', () => {
      entry.openedAt = Date.now();
      // The local shell hands the keyboard over to the real one.
      this.#closeLocalShell(entry);
      entry.term.write('\x1b[2J\x1b[H');
      // AgentCore replays only what was missed while disconnected, never the screen, so
      // a reopened tab lands on a blank face unless the browser puts its own tail back
      // first. Origin transports have no history to restore and skip this.
      this.transport.restoreInto?.(entry.term, entry.facet.face, this.slot);
      attach = new AttachAddon(ws);
      entry.term.loadAddon(attach);
      this.#sendSize(entry);
      this.#repaint(entry, ws);
      counted = true;
      this.openCount += 1;
      this.onConnection(this.openCount);
    });

    ws.addEventListener('close', (event) => {
      attach?.dispose();
      const opened = counted;
      if (counted) {
        counted = false;
        this.openCount = Math.max(0, this.openCount - 1);
        this.onConnection(this.openCount);
      }
      if (entry.ws !== ws) return;
      entry.ws = null;
      // Whatever went wrong, the face keeps a keyboard: the local shell comes back first and
      // the reason is printed above its prompt. Writing the reason before reopening the shell
      // either had the shell's clear-screen erase it, or — when the shell was already up —
      // wrote it across the line being typed, once a second.
      this.#openLocalShell(entry);
      if (event.code === 1011) {
        const message = /AWS login required/i.test(event.reason)
          ? 'AWS login required; run `aws login`, then choose Retry'
          : `terminal unavailable${event.reason ? `: ${event.reason}` : ''}; choose Retry to try again`;
        entry.shell.println(`\x1b[31m${message}\x1b[0m`);
        entry.shell.reprompt();
        return;
      }
      // Backoff resets only after a connection that actually held. A face that never opened
      // has openedAt 0, which read as "held for decades" and pinned every retry at one second.
      if (opened && Date.now() - entry.openedAt >= 30_000) entry.failures = 0;
      const delay = Math.min(1000 * 2 ** entry.failures++, 60_000);
      // The close reason is the only thing that distinguishes "your credentials expired"
      // from "the network blipped". Dropping it leaves an unfalsifiable retry loop.
      const why = event.reason ? ` (${event.reason})` : event.code ? ` (code ${event.code})` : '';
      entry.shell.println(`\x1b[33mchannel closed${why}; retrying in ${Math.ceil(delay / 1000)}s…\x1b[0m`);
      entry.shell.reprompt();
      setTimeout(() => {
        if (this.attached && isPageActive() && !entry.ws) this.#connect(entry);
      }, delay);
    });
  }

  #sendSize(entry) {
    if (entry.ws?.readyState !== WebSocket.OPEN) return;
    entry.ws.send(this.transport.encodeResize(entry.term.cols, entry.term.rows));
  }

  // A face is a whole Herdr window, and a socket can rejoin one that has been drawing for
  // hours: a second device, an AgentCore reattach, or a replay that lost its head. What
  // reaches this terminal is then a stream of partial updates against a screen it never
  // saw. One row smaller and back makes Herdr repaint everything and restate its mouse
  // modes — measured on 0.9.5 — so the face is whole again without knowing its history.
  // An ordinary shell takes the same two resizes as a no-op.
  #repaint(entry, ws) {
    setTimeout(() => {
      if (entry.ws !== ws || ws.readyState !== WebSocket.OPEN || entry.term.rows <= 8) return;
      ws.send(this.transport.encodeResize(entry.term.cols, entry.term.rows - 1));
      setTimeout(() => this.#sendSize(entry), 60);
    }, 400);
  }

}

// xterm.js turns a mouse position into a cell by assuming the terminal is drawn at its
// layout size. A focused face is not: the cube's zoom and perspective still scale it
// (about 8% at rest), so every click landed further right and lower than it was aimed —
// measured, a click on Herdr's "Face 4" tab opened the "+" beside it. A face is a whole
// Herdr window driven by clicks, so the position has to be true. Each mouse event over a
// scaled terminal is replaced by one at the point it would have had unscaled.
const POINTER_EVENTS = ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'wheel'];
const unscaled = new WeakSet();

function unscalePointer(host) {
  for (const type of POINTER_EVENTS) {
    host.addEventListener(type, (event) => {
      if (unscaled.has(event)) return;
      const screen = host.querySelector('.xterm-screen');
      if (!screen?.offsetWidth || !screen.offsetHeight) return;
      const rect = screen.getBoundingClientRect();
      const scaleX = rect.width / screen.offsetWidth;
      const scaleY = rect.height / screen.offsetHeight;
      if (Math.abs(scaleX - 1) < 0.005 && Math.abs(scaleY - 1) < 0.005) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      const init = {
        bubbles: event.bubbles,
        cancelable: event.cancelable,
        composed: event.composed,
        view: event.view,
        detail: event.detail,
        screenX: event.screenX,
        screenY: event.screenY,
        clientX: rect.left + (event.clientX - rect.left) / scaleX,
        clientY: rect.top + (event.clientY - rect.top) / scaleY,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        button: event.button,
        buttons: event.buttons,
        relatedTarget: event.relatedTarget,
      };
      const copy = event instanceof WheelEvent
        ? new WheelEvent(type, { ...init, deltaX: event.deltaX, deltaY: event.deltaY, deltaZ: event.deltaZ, deltaMode: event.deltaMode })
        : new MouseEvent(type, init);
      unscaled.add(copy);
      event.target.dispatchEvent(copy);
    }, true);
  }
}

function jumpPrompt(term, prompts, direction) {
  const buffer = term.buffer.active;
  const atBottom = buffer.viewportY === buffer.baseY;
  const anchor = atBottom ? buffer.baseY + buffer.cursorY : buffer.viewportY;
  const target = promptLine([...prompts].filter((marker) => !marker.isDisposed).map((marker) => marker.line), anchor, direction);
  if (target !== undefined) term.scrollToLine(target);
  else if (direction > 0 && !atBottom) term.scrollToBottom();
}

function terminalTheme(facet) {
  return {
    ...facet.theme,
    selectionBackground: '#ffffff2e',
    black: '#020617',
    red: '#fb7185',
    green: '#34d399',
    yellow: '#facc15',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#e5e7eb',
    brightBlack: '#64748b',
    brightRed: '#fda4af',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#ffffff',
  };
}

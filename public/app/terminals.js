import { AttachAddon } from '/vendor/addon-attach.mjs';
import { isPageActive } from './activity.js';
import { createOriginTransport } from './transport.js';
import { accessoryKeyInput, commandKeyInput, commandPromptDirection, ctrlCode, promptLine } from './terminal-keys.js';
import { OPENING } from './demo-programs.js';
import { createLocalShell } from './local-shell.js';
import { WebglAddon } from '/vendor/addon-webgl.mjs';
import { Terminal } from '/vendor/xterm.mjs';
import { xtermSource } from './cells.js';
import { cellSize } from './cube-canvas.js';
import { FACETS } from './facets.js';
import { stage } from './stage.js';

// Output this recent means a face is doing something. Long enough to bridge the gaps between
// an agent's redraws, short enough that a face going quiet shows while you are looking.
const LIVE_MS = 1200;
// xterm lays its scrollbar over the last of the width.
const SCROLLBAR = 14;

export const TERMINAL_FONT = {
  family: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  size: 13,
  lineHeight: 1.15,
};

// The canvas paints every face from its terminal's buffer. Only the face in use is opened as
// a real xterm, over its own place on the canvas, and it is closed again on the way out: so
// there is one terminal's worth of page, and one extra WebGL context, however many faces.

export class TerminalFleet {
  // The transport is what a face is actually plugged into: today's loopback/Tailscale
  // WebSocket, or an AgentCore shell. It owns opening a face and encoding a resize,
  // which is the whole difference between the two.
  constructor({ slot = 0, onConnection = () => {}, onCtrlChange = () => {}, onLive = () => {}, onTrouble = () => {}, commands = {}, transport } = {}) {
    this.slot = slot;
    this.transport = transport || createOriginTransport();
    this.entries = new Map();
    stage.onFit(() => this.fitAll());
    this.onConnection = onConnection;
    this.onCtrlChange = onCtrlChange;
    // A face started or stopped printing, and a face lost its connection or got it back.
    this.onLive = onLive;
    this.onTrouble = onTrouble;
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
      this.onTrouble(entry.facet.face, null);
    }
  }

  // Puts something on the faces for a visitor with no computer attached. Only a face still
  // on its own shell at an untouched prompt takes one.
  openDemo() {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const entry of this.entries.values()) {
      const command = OPENING[entry.facet.face];
      if (command && (!still || command === 'help')) entry.shell?.run(command);
    }
  }

  /** Sends keystrokes to a face as though they were typed there. */
  input(face, data) {
    this.entries.get(face)?.term.input(data);
  }

  start() {
    if (this.started) return;
    this.started = true;
    for (const facet of FACETS) {
      const host = document.getElementById(`terminal-${facet.face}`);
      const term = new Terminal({
        cursorBlink: true,
        convertEol: true,
        scrollback: 5000,
        fontFamily: TERMINAL_FONT.family,
        fontSize: TERMINAL_FONT.size,
        lineHeight: TERMINAL_FONT.lineHeight,
        allowTransparency: true,
        theme: TERMINAL_THEME,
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

      const source = xtermSource(term, TERMINAL_THEME);
      const entry = { facet, host, term, source, webgl: null, inUse: false, ws: null, failures: 0, openedAt: 0, shell: null, live: 0 };
      term.onWriteParsed(() => this.#markLive(entry));
      this.entries.set(facet.face, entry);
      if (stage.plain) this.#open(entry);
      this.#fit(entry);
      if (this.attached && isPageActive()) this.#connect(entry);
      else this.#openLocalShell(entry);
    }
  }

  focus(face) {
    const entry = this.entries.get(face);
    if (!entry) return;
    if (face !== this.focusedFace) this.#putDown();
    this.focusedFace = face;
    this.#open(entry);
    // Synchronous, inside the tap gesture: iOS only raises the soft keyboard
    // for a focus() that still carries user activation.
    entry.term.focus();
    if (!stage.plain && !entry.webgl) this.#pickUp(entry);
  }

  blur() {
    this.#putDown();
    this.focusedFace = null;
    this.setCtrlArmed(false);
  }

  /** The number of faces changed. The programs behind them keep running, and reattaching
      replays their screens. */
  rebuild() {
    const wasAttached = this.attached;
    this.detach();
    for (const entry of this.entries.values()) {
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

  // Terminals are laid out from their panels, open or not, so the canvas and the real xterm
  // agree on where every character goes.
  #fit(entry) {
    const { host, term } = entry;
    // Computed styles, because offsetLeft and the like round to whole pixels, and a rounded
    // origin is a line of text that jumps when xterm takes over from the canvas.
    const read = (element, property) => Number.parseFloat(getComputedStyle(element)[property]);
    const snap = (value) => Math.round(value * devicePixelRatio) / devicePixelRatio;
    const [top, right, bottom, left] = ['Top', 'Right', 'Bottom', 'Left'].map((side) => read(host, `padding${side}`));
    const [width, height] = [read(host, 'width'), read(host, 'height')];
    const x = read(host.parentElement, 'paddingLeft');
    const y = read(host.parentElement, 'paddingTop') + read(host.parentElement, 'gridTemplateRows');
    const cell = cellSize(TERMINAL_FONT);
    entry.glass = { x, y, width, height, radius: read(host, 'borderTopLeftRadius') };
    entry.at = { x: snap(x + left), y: snap(y + top) };
    const cols = Math.max(2, Math.floor((width - left - right - SCROLLBAR) / cell.width));
    const rows = Math.max(1, Math.floor((height - top - bottom) / cell.height));
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
    this.#sendSize(entry);
    this.#paint(entry);
  }

  #paint({ facet, glass, at, source, inUse }) {
    stage.setFace(facet.face, { glass, grids: inUse ? [] : [{ source, ...at }] });
  }

  #open({ term, host }) {
    if (term.element) return;
    term.open(host);
    this.#armStickyCtrl(term);
  }

  // The canvas keeps the text until xterm has drawn its own, so there is no blank between.
  #pickUp(entry) {
    entry.webgl = new WebglAddon();
    entry.webgl.onContextLoss(() => entry.webgl?.dispose());
    const drawn = entry.term.onRender(() => {
      drawn.dispose();
      if (!entry.webgl) return;
      entry.inUse = true;
      this.#paint(entry);
    });
    entry.term.loadAddon(entry.webgl);
  }

  #putDown() {
    const entry = this.entries.get(this.focusedFace);
    if (!entry) return;
    entry.term.blur();
    entry.webgl?.dispose();
    entry.webgl = null;
    entry.inUse = false;
    this.#paint(entry);
  }

  #markLive(entry) {
    if (!entry.live) this.onLive(entry.facet.face, true);
    clearTimeout(entry.live);
    entry.live = setTimeout(() => {
      entry.live = 0;
      this.onLive(entry.facet.face, false);
    }, LIVE_MS);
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
      this.onTrouble(entry.facet.face, null);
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
      // Whatever went wrong, the face keeps a keyboard: its own shell comes back. The reason
      // goes to the interface, never into the terminal, where it would read as output.
      this.#openLocalShell(entry);
      if (event.code === 1011) {
        this.onTrouble(entry.facet.face, /AWS login required/i.test(event.reason)
          ? 'AWS login required; run `aws login`, then choose Retry'
          : event.reason || 'The terminal could not start.');
        return;
      }
      // Backoff resets only after a connection that actually held. A face that never opened
      // has openedAt 0, which read as "held for decades" and pinned every retry at one second.
      if (opened && Date.now() - entry.openedAt >= 30_000) entry.failures = 0;
      const delay = Math.min(1000 * 2 ** entry.failures++, 60_000);
      // The close reason is the only thing that distinguishes "your credentials expired"
      // from "the network blipped". Dropping it leaves an unfalsifiable retry loop.
      this.onTrouble(entry.facet.face, event.reason || `The connection closed (code ${event.code}).`);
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

function jumpPrompt(term, prompts, direction) {
  const buffer = term.buffer.active;
  const atBottom = buffer.viewportY === buffer.baseY;
  const anchor = atBottom ? buffer.baseY + buffer.cursorY : buffer.viewportY;
  const target = promptLine([...prompts].filter((marker) => !marker.isDisposed).map((marker) => marker.line), anchor, direction);
  if (target !== undefined) term.scrollToLine(target);
  else if (direction > 0 && !atBottom) term.scrollToBottom();
}

export const TERMINAL_THEME = {
  // Alpha 0 in hex: the WebGL renderer reads the word `transparent` as opaque black.
  background: '#070b1200',
  foreground: '#e3ece6',
  cursor: '#4fd89a',
  cursorAccent: '#070b12',
  selectionBackground: '#4fd89a44',
  black: '#0c1512',
  red: '#ff7b72',
  green: '#4fd89a',
  yellow: '#e8c468',
  blue: '#74a9ff',
  magenta: '#c99bf5',
  cyan: '#5ccfd6',
  white: '#d5e0da',
  brightBlack: '#75849a',
  brightRed: '#ffa198',
  brightGreen: '#8aeabd',
  brightYellow: '#f5dc97',
  brightBlue: '#a5c8ff',
  brightMagenta: '#dfc1fb',
  brightCyan: '#97e6ea',
  brightWhite: '#ffffff',
};

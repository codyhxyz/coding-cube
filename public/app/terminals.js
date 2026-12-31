import { AttachAddon } from '/vendor/addon-attach.mjs';
import { isPageActive } from './activity.js';
import { createOriginTransport } from './transport.js';
import { accessoryKeyInput, commandKeyInput, commandPromptDirection, ctrlCode, promptLine } from './terminal-keys.js';
import { OPENING } from './demo-programs.js';
import { createLocalShell } from './local-shell.js';
import { FitAddon } from '/vendor/addon-fit.mjs';
import { WebglAddon } from '/vendor/addon-webgl.mjs';
import { Terminal } from '/vendor/xterm.mjs';
import { FACETS } from './facets.js';

// Output this recent means a face is doing something. Long enough to bridge the gaps between
// an agent's redraws, short enough that a face going quiet shows while you are looking.
const LIVE_MS = 1200;

export class TerminalFleet {
  // The transport is what a face is actually plugged into: today's loopback/Tailscale
  // WebSocket, or an AgentCore shell. It owns opening a face and encoding a resize,
  // which is the whole difference between the two.
  constructor({ slot = 0, onConnection = () => {}, onCtrlChange = () => {}, onLive = () => {}, onTrouble = () => {}, commands = {}, transport } = {}) {
    this.slot = slot;
    this.transport = transport || createOriginTransport();
    this.entries = new Map();
    this.resizeObserver = new ResizeObserver(() => this.fitAll());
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
      if (!host) continue;

      const term = new Terminal({
        cursorBlink: true,
        convertEol: true,
        scrollback: 5000,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: 13,
        lineHeight: 1.15,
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

      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(host);
      unscalePointer(host);
      this.#armStickyCtrl(term);

      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch (error) {
        console.warn(`WebGL renderer unavailable for ${facet.name}; using xterm fallback`, error);
      }
      const entry = { facet, term, fit, ws: null, failures: 0, openedAt: 0, shell: null, live: 0 };
      term.onWriteParsed(() => this.#markLive(entry));
      this.entries.set(facet.face, entry);
      this.resizeObserver.observe(host);
      if (this.attached && isPageActive()) this.#connect(entry);
      else this.#openLocalShell(entry);
    }
  }

  focus(face) {
    const entry = this.entries.get(face);
    if (!entry) return;
    this.focusedFace = face;
    // Synchronous, inside the tap gesture: iOS only raises the soft keyboard
    // for a focus() that still carries user activation.
    entry.term.focus();
    setTimeout(() => {
      entry.fit.fit();
      entry.term.focus();
      this.#sendSize(entry);
    }, 180);
  }

  blur() {
    this.entries.get(this.focusedFace)?.term.blur();
    this.focusedFace = null;
    this.setCtrlArmed(false);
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
    for (const entry of this.entries.values()) {
      try {
        entry.fit.fit();
        this.#sendSize(entry);
      } catch {
        // Hidden or not yet laid out.
      }
    }
  }

  setWindowActive(active) {
    for (const entry of this.entries.values()) {
      entry.term.options.cursorBlink = active;
      if (this.attached && active && !entry.ws) this.#connect(entry);
    }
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

const TERMINAL_THEME = {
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

import { AttachAddon } from '/vendor/addon-attach.mjs';
import { isPageActive } from './activity.js';
import { createOriginTransport } from './transport.js';
import { accessoryKeyInput, commandKeyInput, commandPromptDirection, ctrlCode, promptLine } from './terminal-keys.js';
import { createLocalShell } from './local-shell.js';
import { FitAddon } from '/vendor/addon-fit.mjs';
import { WebglAddon } from '/vendor/addon-webgl.mjs';
import { Terminal } from '/vendor/xterm.mjs';
import { FACETS } from './facets.js';
import { currentLook, onLook } from './looks.js';

// Coding agents say this for as long as they are busy, and take it away when it is your turn.
const BUSY = 'esc to interrupt';
// They also redraw, and for a moment neither is on the screen.
const SETTLED_MS = 1200;
// How long a face counts as printing after the last thing it printed.
const PRINTING_MS = 1200;

const INVERSE = 0x4000000;
const BACKGROUND = 0x3000000;
const cleared = new WeakSet();

// xterm keeps dim and italic in the same word as the background, takes the word for a colour,
// and paints the clear ground behind them as solid black. Only a real colour gets a rectangle.
// It also blends as if the ground were solid, which halves dim text twice and thins every letter.
function clearGround(webgl) {
  const gl = webgl._renderer._gl;
  const separately = () => gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.blendFunc = separately;
  separately();
  const rectangles = Object.getPrototypeOf(webgl._renderer._rectangleRenderer.value);
  if (cleared.has(rectangles)) return;
  cleared.add(rectangles);
  const update = rectangles._updateRectangle;
  rectangles._updateRectangle = function (vertices, offset, fg, bg, ...where) {
    update.call(this, vertices, offset, fg, bg, ...where);
    if (!(fg & INVERSE) && !(bg & BACKGROUND)) vertices.attributes[offset + 7] = 0;
  };
}

export class TerminalFleet {
  // The transport is what a face is actually plugged into: today's loopback/Tailscale
  // WebSocket, or an AgentCore shell. It owns opening a face and encoding a resize,
  // which is the whole difference between the two.
  constructor({ slot = 0, onConnection = () => {}, onCtrlChange = () => {}, onWaiting = () => {}, onPrinting = () => {}, onPaint = () => {}, commands = {}, transport } = {}) {
    this.slot = slot;
    this.transport = transport || createOriginTransport();
    this.entries = new Map();
    this.resizeObserver = new ResizeObserver(() => this.fitAll());
    this.onConnection = onConnection;
    this.onCtrlChange = onCtrlChange;
    this.onWaiting = onWaiting;
    this.onPrinting = onPrinting;
    this.onPaint = onPaint;
    onLook(() => this.#dress());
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
      if (!entry.ws && !entry.held && isPageActive()) this.#connect(entry);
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
      entry.held = false;
      delete entry.commands.retry;
      ws?.close();
      this.#openLocalShell(entry);
    }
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
        fontSize: 12,
        lineHeight: 1.12,
        allowTransparency: true,
        ...lettering(),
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
        clearGround(webgl);
      } catch (error) {
        console.warn(`WebGL renderer unavailable for ${facet.name}; using xterm fallback`, error);
      }
      const entry = {
        facet, term, fit, ws: null, failures: 0, openedAt: 0, shell: null, held: false, commands: { ...this.commands },
        busy: false, waiting: false, settling: 0, printing: 0,
      };
      this.entries.set(facet.face, entry);
      term.onBell(() => this.#setWaiting(entry, true));
      term.onWriteParsed(() => {
        this.#listen(entry);
        this.#print(entry);
      });
      // xterm has just drawn, and its canvas is only readable until the browser paints.
      term.onRender(() => {
        const canvas = host.querySelector('.xterm-screen canvas:not(.xterm-link-layer)');
        if (canvas) this.onPaint(facet.face, canvas);
      });
      this.resizeObserver.observe(host);
      if (this.attached && isPageActive()) this.#connect(entry);
      else this.#openLocalShell(entry);
    }
    this.#dress();
  }

  focus(face) {
    const entry = this.entries.get(face);
    if (!entry) return;
    this.focusedFace = face;
    this.#setWaiting(entry, false);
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
    const reading = this.entries.get(this.focusedFace);
    if (active && reading) this.#setWaiting(reading, false);
    for (const entry of this.entries.values()) {
      entry.term.options.cursorBlink = active;
      if (this.attached && active && !entry.ws && !entry.held) this.#connect(entry);
    }
  }

  /** Asks every terminal to draw itself again, for whoever wants onPaint. */
  repaint() {
    for (const { term } of this.entries.values()) term.refresh(0, term.rows - 1);
  }

  // The typeface has to be here before xterm measures it, or every column is the width of
  // some other one.
  async #dress() {
    const { id, font, weight, bold } = currentLook();
    await Promise.all([weight, bold].map((each) => document.fonts.load(`${each} 12px "${font}"`)));
    if (id !== currentLook().id) return;
    for (const { term } of this.entries.values()) Object.assign(term.options, lettering());
    this.fitAll();
    this.repaint();
  }

  // An agent that was busy and no longer is has stopped for a person.
  #listen(entry) {
    const { active } = entry.term.buffer;
    let busy = false;
    for (let row = 0; row < entry.term.rows && !busy; row += 1) {
      busy = Boolean(active.getLine(active.baseY + row)?.translateToString(true).includes(BUSY));
    }
    if (busy) {
      clearTimeout(entry.settling);
      entry.settling = 0;
      entry.busy = true;
      this.#setWaiting(entry, false);
    } else if (entry.busy && !entry.settling) {
      entry.settling = setTimeout(() => {
        entry.settling = 0;
        entry.busy = false;
        this.#setWaiting(entry, true);
      }, SETTLED_MS);
    }
  }

  #print(entry) {
    if (!entry.printing) this.onPrinting(entry.facet.face, true);
    clearTimeout(entry.printing);
    entry.printing = setTimeout(() => {
      entry.printing = 0;
      this.onPrinting(entry.facet.face, false);
    }, PRINTING_MS);
  }

  // The face somebody is at has their attention already, unless they are in another window.
  #setWaiting(entry, waiting) {
    const next = waiting && !(entry.facet.face === this.focusedFace && isPageActive());
    if (next === entry.waiting) return;
    entry.waiting = next;
    this.onWaiting([...this.entries.values()].filter((each) => each.waiting).map((each) => each.facet.face));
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
    entry.shell = createLocalShell({ term: entry.term, facet: entry.facet, commands: entry.commands });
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
    entry.held = false;
    delete entry.commands.retry;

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
        // Trying a gateway again can type into whatever Herdr has on screen, so it waits to be
        // asked. Coming back to the page is how a cloud face recovers.
        entry.held = Boolean(this.transport.holdsRefusedFaces);
        entry.commands.retry = () => this.#connect(entry);
        const message = /AWS login required/i.test(event.reason)
          ? 'AWS login required. Run `aws login`, then type retry here.'
          : `${event.reason || 'This terminal closed'}. Type retry to try again.`;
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
        if (this.attached && isPageActive() && !entry.ws && !entry.held) this.#connect(entry);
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

function lettering() {
  const { font, weight, bold, theme } = currentLook();
  return {
    fontFamily: `"${font}", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`,
    fontWeight: weight,
    fontWeightBold: bold,
    theme,
  };
}

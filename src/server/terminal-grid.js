import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import pty from 'node-pty';
import { clampFaceCount, DEFAULT_FACE_COUNT, DEFAULT_WORKSPACE, ensureCubeWorkspace, isHerdrStopped, isMissingCubeWorkspace, listHerdrTabs, locateFace, locateTab, MAX_FACE_COUNT, readHerdrSnapshot, readHerdrState, stillLocated } from './herdr-state.js';
import { HERDR_JOIN, HERDR_WINDOW_ARGS, herdrWindowEnv, steerToPane, steerWindow, windowSize } from './herdr-window.js';
import { PLAIN_SHELL } from '../../public/app/herdr.js';
import { chooseShell, repairDarwinPtyHelper, resolveExecutable } from './shell.js';
import { TerminalHistory } from './terminal-history.js';

const FACE_MIN = 0;
// 0-based, so the last addressable face is the tenth — the AgentCore ceiling, not a
// number of our own choosing. See MAX_FACE_COUNT.
const FACE_MAX = MAX_FACE_COUNT - 1;
const SLOT_MIN = 0;
// Faces x slots is the addressable grid; the two bounds are independent and nothing
// here has ever assumed one from the other.
const SLOT_MAX = 3;
// How much a browser may send before its terminal exists. Typing and a paste fit; each
// message also counts for what it costs to hold, or a million tiny ones would pass.
const EARLY_LIMIT = 1024 * 1024;
const EARLY_MESSAGE_COST = 256;
const RESIZE_MAGIC = Buffer.from('CUBE');
const REDRAW_MS = 60;
// The page tries again by itself after the first, and waits for a person after the second.
const NOT_READY = 1013;
const NOT_WORKING = 1011;
const START_POLL_MS = 100;
const START_TRIES = 100;
// Bytes waiting for one device. When every device on a face has this much waiting, the
// program printing is made to wait, as any terminal would make it.
const PAUSE_AT = 1024 * 1024;
// One device this far behind another is sent nothing more until it has caught up, and is
// then shown the face afresh. Above the largest replay, 1M characters of three bytes, so
// that being shown the face cannot itself put a device behind.
const SKIP_AT = 4 * 1024 * 1024;

export class TerminalGrid {
  // provision: false is for a host that provisions the Face tabs itself before any face
  // can attach (agentcore.js bootstraps them); the grid then only spawns windows.
  constructor({ cwd, shell, herdr, workspace = DEFAULT_WORKSPACE, faceCount = DEFAULT_FACE_COUNT, provision = true } = {}) {
    repairDarwinPtyHelper();
    this.cwd = cwd || os.homedir();
    this.shell = chooseShell(shell);
    this.herdr = resolveExecutable(herdr);
    this.workspace = workspace;
    this.provision = provision;
    this.preparedAt = 0;
    this.workspaceReady = false;
    this.faceCount = clampFaceCount(faceCount).faces;
    if (herdr && !this.herdr) throw new Error(`executable not found: ${herdr}`);
    this.sessions = new Map();
  }

  // What the startup window offers, or null when the faces here are ordinary shells. Only
  // opening a face starts Herdr, so while it is stopped there is nothing to offer.
  async openTabs() {
    if (!this.herdr) return null;
    try {
      return listHerdrTabs(await readHerdrSnapshot(this.herdr), this.workspace);
    } catch (error) {
      if (isHerdrStopped(error)) return [];
      throw error;
    }
  }

  // Makes sure every face has a home tab to open on. The Face N tabs are only where each
  // window starts — see herdr-window.js — but without them a fresh Herdr has one tab and
  // six windows would open onto the same pane, typing into each other.
  //
  // The count only ever grows. A browser that widens its cube asks for a face this
  // workspace has never had a tab for, and that request is the whole protocol on the
  // local path — there is no second endpoint to call. Narrowing it again is the
  // browser rendering fewer faces; the tabs stay, because one of them may hold an
  // agent mid-task.
  async prepare(faceCount = this.faceCount) {
    // The current count is the fallback, so a nonsense argument can only leave the
    // workspace as wide as it already is — never narrow it. Raised before queueing, so
    // the runs below can only ever see the width grow.
    const wanted = clampFaceCount(Math.max(faceCount, this.faceCount), this.faceCount).faces;
    const grew = wanted > this.faceCount;
    this.faceCount = wanted;
    if (!this.herdr || !this.provision) return;
    // Widening the cube reconnects every face at once, so ten of these arrive together
    // asking for ten different widths. Overlapping them lets a plain snapshot read land
    // between a widening and its result and publish the SHORTER target list, which
    // leaves faces 7..10 with "no terminal on this host". One at a time, in the order
    // they asked, so the last word always belongs to the widest request.
    this.preparing = (this.preparing ?? Promise.resolve())
      .then(() => this.#prepareOnce(wanted, grew), () => this.#prepareOnce(wanted, grew));
    return this.preparing;
  }

  async #prepareOnce(wanted, grew) {
    // A face with no terminal id yet is the one case the throttle must not swallow.
    if (!grew && Date.now() - this.preparedAt < 1000) return;
    try {
      await (this.workspaceReady && !grew
        ? readHerdrState(this.herdr, this.workspace)
        : ensureCubeWorkspace(this.herdr, this.workspace, this.cwd, wanted));
    } catch (error) {
      // The workspace can vanish after a successful provision — closed by hand in
      // HerdR, or a herdr restart that dropped its state. The fast read path then
      // fails closed with "found 0" on every attach, and the Retry the UI offers
      // can never heal it. Fall back to provisioning, which is idempotent and
      // only ever creates; anything else still throws.
      if (!(this.workspaceReady && !grew && isMissingCubeWorkspace(error, this.workspace))) throw error;
      this.workspaceReady = false;
      await ensureCubeWorkspace(this.herdr, this.workspace, this.cwd, wanted);
    }
    this.workspaceReady = true;
    this.preparedAt = Date.now();
  }

  // Where a new window has to go: the tab it was asked for, or else the face's
  // own Face N tab, which this makes if it has to. Only that second case ever
  // creates anything, so a cube opened on existing tabs leaves Herdr as it found it.
  //
  // Null for an ordinary shell. Throws when there is no such tab: a window opened anyway
  // would be on whatever Herdr last showed, and would be typed into there.
  async #aim(face, tab) {
    if (!this.herdr || tab === PLAIN_SHELL) return null;
    const locate = async () => {
      const snapshot = await this.#snapshot();
      return tab ? locateTab(snapshot, tab) : locateFace(snapshot, this.workspace, face);
    };
    let target = await locate();
    if (!target && !tab) {
      await this.prepare(face + 1);
      target = await locate();
    }
    if (!target) throw new Error(tab ? 'that Herdr tab is closed' : `Herdr has no Face ${face + 1} tab`);
    return target;
  }

  // A Herdr client starts the server when there is none, and that is how it comes up on a
  // machine where nobody has opened Herdr yet. This one has no viewers, because it opens on
  // whatever the server brings back, and it goes as soon as the server answers.
  async #snapshot() {
    try {
      return await readHerdrSnapshot(this.herdr);
    } catch (error) {
      if (!isHerdrStopped(error)) throw error;
    }
    this.starting ??= this.#startHerdr().finally(() => { this.starting = null; });
    return this.starting;
  }

  async #startHerdr() {
    const client = pty.spawn(this.herdr, HERDR_WINDOW_ARGS, { cwd: this.cwd, env: herdrWindowEnv(process.env) });
    try {
      for (let tries = START_TRIES; ; tries -= 1) {
        await sleep(START_POLL_MS);
        try {
          return await readHerdrSnapshot(this.herdr);
        } catch (error) {
          if (!tries || !isHerdrStopped(error)) throw error;
        }
      }
    } finally {
      client.kill();
    }
  }

  async attach(faceValue, slotValue, ws, tab = null) {
    const face = normalizeInteger(faceValue, FACE_MIN, FACE_MAX);
    const slot = normalizeInteger(slotValue, SLOT_MIN, SLOT_MAX);
    // Finding the window can take seconds, and the page sends its size and accepts typing
    // from the moment it opens. What arrives before there is a terminal waits for it.
    let session = null;
    const early = [];
    let held = 0;
    ws.on('message', (raw, isBinary) => {
      if (session) {
        this.#receive(session, ws, raw, isBinary);
        return;
      }
      if (held > EARLY_LIMIT) return;
      held += raw.length + EARLY_MESSAGE_COST;
      early.push([raw, isBinary]);
      if (held <= EARLY_LIMIT) return;
      // Part of what was typed is worse than none of it, so nothing is delivered.
      early.length = 0;
      console.error(`face ${face + 1} closed: over ${EARLY_LIMIT} bytes arrived before its terminal opened`);
      refuse(ws, NOT_READY, 'too much typed too soon');
    });
    let target;
    try {
      target = await this.#aim(face, tab);
    } catch (error) {
      console.error(`face ${face + 1} closed before it reached its tab, and what was typed into it is dropped: ${error.message}`);
      refuse(ws, NOT_READY, tab ? 'its Herdr tab is closed' : 'Herdr is not ready');
      return null;
    }
    // A browser that gave up meanwhile has already fired 'close'. Joining now registers a
    // listener that will never run: the PTY leaks, and in AgentCore the phantom client keeps
    // /ping reporting a human at the keyboard.
    if (ws.readyState !== ws.OPEN) return null;
    session = this.#getSession(face, slot, tab, target);
    const joining = session.clients.size > 0;
    session.clients.add(ws);
    ws.on('close', () => {
      session.clients.delete(ws);
      session.skipped.delete(ws);
      if (!session.clients.size) this.#closeSession(session);
    });
    // A second device on a face that is already open. A shell never redraws itself, so it
    // is shown what was printed; a Herdr window is made to redraw.
    if (joining) this.#send(session, ws, session.history ? String(session.history) : HERDR_JOIN);
    for (const [raw, isBinary] of early) this.#receive(session, ws, raw, isBinary);
    if (joining && !session.history) this.#redraw(session);

    return { face, slot, sessionId: session.id };
  }

  #output(session, chunk) {
    session.history?.push(chunk);
    for (const client of session.clients) {
      if (session.skipped.has(client)) continue;
      this.#send(session, client, chunk);
      if (client.bufferedAmount > SKIP_AT) session.skipped.add(client);
    }
    // Never for one slow device alone: a phone that stops reading must not freeze the
    // laptop beside it. And never with nobody left: a program prints as it exits, and one
    // whose terminal is not read again hangs there, holding the terminal open.
    if (session.clients.size && [...session.clients].every((client) => client.bufferedAmount > PAUSE_AT)) session.pty.pause();
  }

  #send(session, client, text) {
    if (client.readyState !== client.OPEN) return;
    client.send(text, () => this.#sent(session, client));
  }

  #sent(session, client) {
    // A backlog can finish long after its device or its terminal has gone.
    if (client.readyState !== client.OPEN || this.sessions.get(session.id) !== session) return;
    if (session.skipped.has(client) && client.bufferedAmount === 0) {
      session.skipped.delete(client);
      // A full reset first: what it missed may have been anything.
      if (session.history) this.#send(session, client, `\x1bc${session.history}`);
      else {
        this.#send(session, client, HERDR_JOIN);
        this.#redraw(session);
      }
    }
    if (client.bufferedAmount < PAUSE_AT / 2) session.pty.resume();
  }

  #receive(session, ws, raw, isBinary) {
    if (!isBinary || raw.length !== 8 || !raw.subarray(0, 4).equals(RESIZE_MAGIC)) {
      const text = isBinary ? raw.toString('latin1') : String(raw);
      // A window on its way to its tab holds what is typed until it is there.
      if (session.steer) session.steer.input(text);
      else session.pty.write(text);
      return;
    }

    const cols = raw.readUInt16BE(4);
    const rows = raw.readUInt16BE(6);
    if (cols < 20 || cols > 220 || rows < 8 || rows > 80) {
      ws.close(1003, 'invalid terminal size');
      return;
    }

    session.size = { cols, rows };
    if (session.redraw || session.steer?.busy) return;
    this.#fit(session);
  }

  // The size its devices asked for, or what the way to its tab needs: see windowSize().
  #fit(session) {
    this.#resize(session, windowSize(session.steer, session.size));
  }

  // One row smaller than it really is. The size asked for can be newer than that, and a row
  // less than it can be no change at all, which Herdr does not answer.
  #shrink(session) {
    const rows = session.pty.rows - 1;
    this.#resize(session, { cols: session.pty.cols, rows });
    return rows;
  }

  // node-pty resizes by descriptor number, and a closed one is soon another face's.
  #resize(session, { cols, rows }) {
    if (!session.open) return;
    try {
      session.pty.resize(cols, rows);
    } catch {
      // The client is already gone; onExit is about to close this session.
    }
  }

  // Herdr repaints everything and restates its mouse, paste and focus modes when its size
  // changes, and at no other time a gateway can ask for. So: one row smaller and back, far
  // enough apart that Herdr sees both. A size arriving in between is the one it goes back
  // to; applied at once it could cancel the change before Herdr looked.
  //
  // A window still on its way to its tab is about to do this anyway.
  #redraw(session) {
    if (session.redraw || session.steer?.pending) return;
    session.redraw = true;
    this.#shrink(session);
    setTimeout(() => {
      session.redraw = false;
      this.#fit(session);
    }, REDRAW_MS).unref();
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) this.#closeSession(session);
  }

  #closeSession(session) {
    if (this.sessions.get(session.id) !== session) return;
    this.sessions.delete(session.id);
    for (const client of session.clients) {
      try {
        client.close(1001, 'terminal detached');
      } catch {
        // Client may already be gone.
      }
    }
    // Nobody is watching now, so what it prints as it exits must not pause it again.
    session.clients.clear();
    try {
      session.pty.kill();
    } catch {
      // PTY may already be dead.
    }
    // It may have been paused for a device that has just gone; see #output().
    session.pty.resume();
  }

  // The tab is part of which session this is: two browsers that put different tabs on the
  // same face are looking at two windows, and must not end up typing into one.
  #getSession(face, slot, tab, target) {
    const id = tab ? `${face}.${slot}.${tab}` : `${face}.${slot}`;
    const existing = this.sessions.get(id);
    if (existing) return existing;

    const herdr = tab === PLAIN_SHELL ? null : this.herdr;
    const env = {
      ...herdrWindowEnv(process.env),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CODING_CUBE_FACE: String(face),
      CODING_CUBE_SLOT: String(slot),
      CODING_CUBE_SESSION: id,
    };

    const size = { cols: 90, rows: 28 };
    // A whole Herdr client, not `terminal attach` to one pane: the face is a window with
    // the session's sidebar, tabs and splits in it, and every window keeps its own place.
    const term = pty.spawn(
      herdr || this.shell,
      herdr ? HERDR_WINDOW_ARGS : [],
      { name: 'xterm-256color', ...size, cwd: this.cwd, env },
    );

    const session = {
      id,
      face,
      slot,
      pty: term,
      clients: new Set(),
      skipped: new Set(),
      open: true,
      history: herdr ? null : new TerminalHistory(),
      size,
      redraw: false,
    };

    term.onData((chunk) => this.#output(session, chunk));
    // Not onExit, which can come well after the descriptor is closed.
    term.on('close', () => { session.open = false; });

    if (target) {
      session.steer = steerWindow(face, {
        keys: steerToPane(target),
        onData: (listener) => {
          const subscription = term.onData(listener);
          return () => subscription.dispose();
        },
        write: (text) => term.write(text),
        shrink: () => this.#shrink(session),
        confirm: async () => stillLocated(await readHerdrSnapshot(this.herdr), target),
        onDone: () => this.#fit(session),
        onGiveUp: (why, again) => {
          for (const client of session.clients) refuse(client, again ? NOT_READY : NOT_WORKING, why);
          this.#closeSession(session);
        },
      });
    }

    term.onExit(({ exitCode, signal }) => {
      session.steer?.stop();
      if (this.sessions.get(id) === session) this.sessions.delete(id);
      for (const client of session.clients) {
        send(client, `\r\n\x1b[31mprocess ended (${exitCode ?? signal}); reconnecting…\x1b[0m\r\n`);
        client.close(1012, 'shell exited');
      }
    });

    this.sessions.set(id, session);
    return session;
  }
}

function normalizeInteger(value, min, max, fallback = min) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(number)));
}

// The page prints why on its own shell. The last Herdr window there may have left line
// wrapping off, which would cut the message short, so the terminal is reset first.
function refuse(ws, code, why) {
  send(ws, '\x1bc');
  ws.close(code, why);
}

function send(ws, text) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(text);
}

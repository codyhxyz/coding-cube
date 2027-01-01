// A face is a whole Herdr window: a full `herdr` client in the face's PTY, drawing its
// own sidebar, tab bar and split panes. Herdr 0.9 gives every attached client its own
// workspace and tab, so ten faces are ten independent windows onto one session.
//
// Nothing in Herdr's API can aim one client: `workspace focus` and `tab focus` move every
// client at once (measured on 0.9.5). So a window aims itself, through its own keyboard,
// the way a person would: the Go to picker, a search for the tab, Enter.
// Prefix + g + / is the stock binding and survives the custom keymaps measured here;
// Herdr reads it from a plain xterm.js, which speaks no kitty keyboard protocol.

export const HERDR_WINDOW_ARGS = ['--session', 'default'];

// The way to one exact tab. By pane id, never by name: a search for "Face 3" also finds
// "Face 3 notes", and went there when that tab was listed first. `above` is how many other
// rows the search leaves above the pane — see locateTab().
export function steerToPane({ paneId, above }) {
  return ['\x02', 'g', '/', paneId, ...Array(above).fill('\x1b[B'), '\r'];
}

// A client inherits these from whatever spawned the gateway, and Herdr refuses to start
// inside a Herdr pane ("nested herdr is disabled by default").
// A plain shell must not have them either: it would take itself for the pane the gateway
// was started in, and the tab rename plugin then names that tab after every face.
export function herdrWindowEnv(env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (key.startsWith('HERDR_')) delete clean[key];
  }
  return clean;
}

// What a second device needs before it can watch a window that is already open. A resize
// makes Herdr redraw the whole screen and restate its mouse, paste and focus modes. The
// alternate screen and autowrap it sets only once, as it starts (measured on 0.9.5), so
// they are restated here.
export const HERDR_JOIN = '\x1b[?1049h\x1b[?7l';

// How a client shows it has taken a key, all measured on 0.9.5. It opens the alternate
// screen at once but only connects to its server about 250 ms later, and a key typed in
// between is lost: the prefix vanished and everything after it, Enter included, went into
// whatever pane the window happened to open on. So each key waits for the answer to the
// one before it, never for a clock.
//
// The first drawn frame says the client is connected. Its state is still arriving then,
// and on a busy machine that knocked it back out of prefix mode one time in four. It says
// so when it happens, by changing keyboard mode again, so the prefix is held for a moment
// and typed afresh if it did not stick. The picker's title says the picker has the keys.
const FRAME = '\x1b[?2026h';
const FRAME_END = '\x1b[?2026l';
const PASTE_MODE = '\x1b[?2004h';
const KEYBOARD_MODE = /\x1b\[>(\d+)u/g;
const PREFIX_MODE = '31';
const PICKER_TITLE = ' Go to ';
const SETTLE_MS = 250;
const HOLD_MS = 60;
const ANSWER_MS = 3000;
const KEY_GAP_MS = 60;
const PREFIX_TRIES = 10;
const DIALOG_MS = 500;
const HELD_LIMIT = 1024 * 1024;
// Herdr does not open the picker in a window of 10 rows or fewer, which is what a phone on
// its side has. Measured on 0.9.5; it does in 11.
const PICKER_ROWS = 12;

const connected = (output) => output.includes(FRAME);
const inPrefixMode = (output) => [...output.matchAll(KEYBOARD_MODE)].at(-1)?.[1] === PREFIX_MODE;

// Only Herdr's server restates these modes, in answer to a new size, with a whole frame. One
// that is taller is its answer to an earlier size, from before the window moved.
const REPAINT = /\x1b\[\?2004h([^]*?)\x1b\[\?2026l/g;
function repainted(output, rows) {
  return [...output.matchAll(REPAINT)].some(([, frame]) => Math.max(...drawn(frame).keys()) <= rows);
}

// What a terminal says by itself when Herdr asks for its colours and abilities. Herdr puts
// off its first frame for 250 ms waiting for these, and never passes them to a pane.
const TERMINAL_REPLY = /^(?:\x1b\](?:1[01]|4;\d+);rgb:[\da-f/]+(?:\x07|\x1b\\)|\x1b\[\?[\d;]*(?:\$y|[cnu])|\x1b\[6;\d+;\d+t)+$/i;

// A click or a pointer's path belongs to the screen it was made on. By the time the window
// is on its tab that screen is gone: a click on the tab bar, kept, opened another tab.
const MOUSE = /\x1b\[<[\d;]+[Mm]/g;

// What a person needs to get through one of Herdr's own dialogs: Enter, Tab, Escape, the
// arrows and the mouse. None of it is text, should the dialog go a moment sooner.
const DIALOG_KEYS = /^(?:[\r\t]|\x1b(?:[[O][A-DZ])?|\x1b\[<[\d;]+[Mm])+$/;

// Herdr draws only the cells that change, moving the cursor to each run of them. This puts
// the runs back in their places: row number to text, with '\0' where nothing was drawn.
const NOT_A_MOVE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-GI-~]|[^[\]])/g;
function drawn(output, rows = new Map()) {
  for (const [, row, column, text] of output.replace(NOT_A_MOVE, '').matchAll(/\x1b\[(\d+);(\d+)H([^\x1b]*)/g)) {
    const line = (rows.get(Number(row)) ?? '').padEnd(column - 1, '\0');
    rows.set(Number(row), line.slice(0, column - 1) + text + line.slice(column - 1 + text.length));
  }
  return rows;
}

// Where the picker's title is, or null while there is no picker. A space that was already
// on screen is not drawn again.
function findPicker(output) {
  for (const [row, line] of drawn(output)) {
    const column = line.replaceAll('\0', ' ').indexOf(`${PICKER_TITLE}─`);
    if (column >= 0) return { row, column };
  }
  return null;
}

// Nothing behind the picker can draw over it, however busy, so a title that is drawn over
// means the picker has gone.
function drawnOver(output, { row, column }) {
  const cells = drawn(output).get(row)?.slice(column, column + PICKER_TITLE.length) ?? '';
  return [...cells].some((cell, index) => cell !== '\0' && cell !== PICKER_TITLE[index]);
}

// The size a window should have now: the one its viewers asked for, but tall enough for the
// picker while it is on its way to its tab.
export function windowSize(steer, { cols, rows }) {
  return { cols, rows: steer?.pending ? Math.max(rows, PICKER_ROWS) : rows };
}

// Whether one of Herdr's dialogs is on the screen: its welcome, its settings or its news. On
// a phone the welcome is an empty box, so there are no words to know it by. But Herdr puts
// them all in the middle of the window, and a program has only a pane, beside the sidebar
// or below the header.
function dialogUp(screen) {
  const width = Math.max(...[...screen.values()].map((line) => line.length));
  const height = Math.max(...screen.keys());
  const near = (before, after) => Math.abs(before - after) <= 1;
  for (const [top, line] of screen) {
    const left = line.indexOf('┌');
    const right = line.lastIndexOf('┐');
    if (left < 1 || right < left || !near(left, width - 1 - right)) continue;
    for (const [bottom, other] of screen) {
      if (bottom > top && other[left] === '└' && other[right] === '┘' && near(top - 1, height - bottom)) return true;
    }
  }
  return false;
}

// Takes a fresh client to its tab, and keeps what its viewers type until it is there.
//
//   write(text)   types into the client
//   shrink()      makes the client one row smaller than it is, and says how many that leaves
//   confirm()     resolves to whether the tab is still where the keys were aimed
//   onDone()      the window is on its tab; give it back its size
//   onGiveUp(why, again)
//                 it may be on any tab at all, so it must not be typed into. `again` is
//                 false when Herdr took none of the keys: they may be bound to something
//                 else, and every new try types them into whatever is on screen
//
// Viewers type through input(). Everything they send before onDone() is held and then
// delivered in order: a client opens on whatever its session last looked at, which can be
// another agent, and a person types as soon as they see a screen. While `busy` the caller
// must also leave the client's size alone.
//
// That it has arrived is observed, in two steps, because a key typed at the wrong moment is
// lost. Enter closes the picker at once, but the client still shows the tab it came from
// until its server answers, and what is typed meanwhile goes nowhere (0 of 12 lines
// arrived). That tab can be drawing all the while, so the next frame proves nothing. A new
// size does: it is sent after the move, and only the server can answer it.
//
// A picker that lost its row opens whichever one moved up, so the tab is looked for again
// once the picker has closed. That is done while Herdr repaints, and takes less time.
//
// Herdr's own dialogs take every key, the prefix too. They are for a person, so while one is
// up its keys go through, and nothing else does.
//
// Mouse reports must not get through either. A pointer merely resting over the face moves the
// picker's selection to the row under it, so Enter opened whatever tab the mouse happened
// to be on — measured in a browser. Nothing headless has a mouse to show it.
export function steerWindow(face, { keys, onData, write, shrink, confirm, onDone = () => {}, onGiveUp }) {
  const [prefix, goTo, ...rest] = keys;
  let output = '';
  let answered = null;
  let timer = null;
  let picker = null;
  let held = [];
  let heldLength = 0;
  let typed = false;
  let arrived = false;
  let dialog = false;
  let screen = new Map();
  let undrawn = '';
  const control = {
    pending: true,
    busy: false,
    input(text) {
      if (arrived || (control.pending && !control.busy && TERMINAL_REPLY.test(text))) {
        write(text);
        return;
      }
      if (!control.pending) return;
      if (dialog && DIALOG_KEYS.test(text)) {
        write(text);
        return;
      }
      const kept = text.replace(MOUSE, '');
      if (!kept) return;
      held.push(kept);
      heldLength += kept.length;
      if (heldLength > HELD_LIMIT) giveUp('open before too much was typed', true);
    },
    stop() {
      control.pending = false;
      control.busy = false;
      answered = null;
      held = [];
      clearTimeout(timer);
      unsubscribe();
    },
  };

  const after = (ms, next) => {
    clearTimeout(timer);
    timer = setTimeout(next, ms);
    timer.unref?.();
  };
  const send = (key) => {
    output = '';
    write(key);
  };
  const waitFor = (test, what, next) => {
    answered = () => {
      if (!test(output)) return;
      answered = null;
      next();
    };
    after(ANSWER_MS, () => giveUp(what));
  };
  const giveUp = (what, again = !typed || Boolean(picker)) => {
    control.stop();
    console.error(`face ${face + 1} closed before it reached its tab, and what was typed into it is dropped: Herdr did not ${what}`);
    onGiveUp(`Herdr did not ${what}`, again);
  };

  const typePrefix = (tries = PREFIX_TRIES) => {
    control.busy = true;
    typed = true;
    waitFor(inPrefixMode, 'take its prefix key', () => after(HOLD_MS, () => {
      if (!inPrefixMode(output)) {
        if (tries > 1) typePrefix(tries - 1);
        else giveUp('stay in prefix mode');
        return;
      }
      waitFor(() => (picker = findPicker(output)), 'open its Go to picker', () => search(rest));
      send(goTo);
    }));
    after(DIALOG_MS, () => {
      if (dialogUp(screen)) waitForPerson();
      else after(ANSWER_MS - DIALOG_MS, () => giveUp('take its prefix key'));
    });
    send(prefix);
  };
  const waitForPerson = () => {
    dialog = true;
    control.busy = false;
    answered = () => {
      // A person can take minutes, with a busy program behind the dialog all the while.
      output = '';
      if (dialogUp(screen)) return;
      answered = null;
      dialog = false;
      after(HOLD_MS, typePrefix);
    };
  };
  // The picker has the keyboard now, so none of these can reach a pane.
  const search = ([key, ...more]) => {
    if (more.length) {
      send(key);
      after(KEY_GAP_MS, () => search(more));
      return;
    }
    waitFor(() => drawnOver(output, picker), 'go to its tab', () => {
      const confirmed = confirm().catch(() => false);
      output = '';
      const rows = shrink();
      waitFor(() => repainted(output, rows), 'show its tab', async () => {
        const there = await confirmed;
        if (!control.pending) return;
        if (there) finish();
        else giveUp('keep its tab where it was');
      });
    });
    send(key);
  };
  const finish = () => {
    const waiting = held;
    control.stop();
    arrived = true;
    onDone();
    for (const text of waiting) write(text);
  };

  const unsubscribe = onData((chunk) => {
    output += chunk;
    undrawn += chunk;
    const whole = undrawn.lastIndexOf(FRAME_END) + FRAME_END.length;
    if (whole >= FRAME_END.length) {
      // A new size is a new screen.
      const repaint = undrawn.lastIndexOf(PASTE_MODE, whole);
      if (repaint >= 0) screen = new Map();
      drawn(undrawn.slice(Math.max(repaint, 0), whole), screen);
      undrawn = undrawn.slice(whole);
    }
    answered?.();
  });
  waitFor(connected, 'draw its first screen', () => after(SETTLE_MS, typePrefix));

  return control;
}

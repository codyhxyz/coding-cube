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

// The Face N tab is only where a window starts. Anything after that is the person's.
export function homeTab(face) {
  return `Face ${face + 1}`;
}

export function steerKeys(face) {
  return goTo(homeTab(face));
}

// The way to one exact tab, whatever it is called: the picker finds panes by id too, and
// `above` is how many other rows that search leaves above it — see locateTab().
export function steerToPane({ paneId, above }) {
  return goTo(paneId, above);
}

function goTo(search, above = 0) {
  return ['\x02', 'g', '/', search, ...Array(above).fill('\x1b[B'), '\r'];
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
const KEYBOARD_MODE = /\x1b\[>(\d+)u/g;
const PREFIX_MODE = '31';
const PICKER_TITLE = 'Goto';
const ESCAPES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|.)/g;
const SETTLE_MS = 250;
const HOLD_MS = 60;
const ANSWER_MS = 3000;
const KEY_GAP_MS = 60;
const PREFIX_TRIES = 10;

const connected = (output) => output.includes(FRAME);
const inPrefixMode = (output) => [...output.matchAll(KEYBOARD_MODE)].at(-1)?.[1] === PREFIX_MODE;
// Herdr redraws only the cells that change, so the title arrives cut up by cursor moves
// and without the spaces that were already on screen.
const pickerOpen = (output) => output.replace(ESCAPES, '').replace(/\s/g, '').includes(PICKER_TITLE);

// Takes a fresh client to its tab. Returns { typing, stop }: while `typing` is true the
// caller must hold back its viewers' input, and stop() cancels a steer still pending.
//
// A client that does not answer is left where it opened, with nothing more typed into it.
//
// Holding input back is not optional. Herdr tracks every mouse motion, and a pointer
// merely resting over the face moves the Go to picker's selection to the row under it,
// so Enter opened whatever tab the mouse happened to be on — measured in a browser, where
// a face sent home to Face 3 landed on Face 5. Nothing headless has a mouse to show it.
export function steerWindow(face, { onData, write, onDone = () => {}, keys = steerKeys(face) }) {
  const [prefix, goTo, ...rest] = keys;
  let output = '';
  let answered = null;
  let timer = null;
  const control = {
    typing: false,
    stop() {
      control.typing = false;
      answered = null;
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
  const giveUp = (what) => {
    control.stop();
    console.error(`face ${face + 1} stays where it opened: Herdr did not ${what}`);
  };

  const typePrefix = (tries = PREFIX_TRIES) => {
    control.typing = true;
    waitFor(inPrefixMode, 'take its prefix key', () => after(HOLD_MS, () => {
      if (!inPrefixMode(output)) {
        if (tries > 1) typePrefix(tries - 1);
        else giveUp('stay in prefix mode');
        return;
      }
      waitFor(pickerOpen, 'open its Go to picker', () => search(rest));
      send(goTo);
    }));
    send(prefix);
  };
  // The picker has the keyboard now, so none of these can reach a pane.
  const search = ([key, ...more]) => {
    send(key);
    if (more.length) {
      after(KEY_GAP_MS, () => search(more));
      return;
    }
    // Enter is written: the window is home, and the keyboard is its viewers' again.
    control.stop();
    onDone();
  };

  const unsubscribe = onData((chunk) => {
    output += chunk;
    answered?.();
  });
  waitFor(connected, 'draw its first screen', () => after(SETTLE_MS, typePrefix));

  return control;
}

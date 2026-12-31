// A face is a whole Herdr window: a full `herdr` client in the face's PTY, drawing its
// own sidebar, tab bar and split panes. Herdr 0.9 gives every attached client its own
// workspace and tab, so ten faces are ten independent windows onto one session.
//
// Nothing in Herdr's API can aim one client: `workspace focus` and `tab focus` move every
// client at once (measured on 0.9.5). So a window aims itself, through its own keyboard,
// the way a person would: the Go to picker, a search for the face's home tab, Enter.
// Prefix + g + / is the stock binding and survives the custom keymaps measured here;
// Herdr reads it from a plain xterm.js, which speaks no kitty keyboard protocol.

export const HERDR_WINDOW_ARGS = ['--session', 'default'];

// The Face N tab is only where a window starts. Anything after that is the person's.
export function homeTab(face) {
  return `Face ${face + 1}`;
}

export function steerKeys(face) {
  return ['\x02', 'g', '/', homeTab(face), '\r'];
}

// A client inherits these from whatever spawned the gateway, and Herdr refuses to start
// inside a Herdr pane ("nested herdr is disabled by default").
export function herdrWindowEnv(env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    if (key.startsWith('HERDR_')) delete clean[key];
  }
  return clean;
}

const ALT_SCREEN = '\x1b[?1049h';

// What a second device needs before it can watch a window that is already open. The page
// resizes a face by one row and back as it connects, and Herdr answers by redrawing the
// whole screen and restating its mouse, paste and focus modes. The alternate screen and
// autowrap it sets only once, as it starts (measured on 0.9.5), so they are restated here.
export const HERDR_JOIN = `${ALT_SCREEN}\x1b[?7l`;

const SETTLE_MS = 250;
const SETTLE_MAX_MS = 3000;
const KEY_GAP_MS = 120;

// Watches a fresh client's output and, once it has drawn its first screen, types the
// keys that take it home. Returns { typing, stop }: while `typing` is true the caller
// must hold back its viewers' input, and stop() cancels a steer still pending.
//
// The alternate screen is the client saying it has taken the terminal; the settle after
// it waits out the first full paint, so the prefix lands on a client that is listening.
//
// Holding input back is not optional. Herdr tracks every mouse motion, and a pointer
// merely resting over the face moves the Go to picker's selection to the row under it,
// so Enter opened whatever tab the mouse happened to be on — measured in a browser, where
// a face sent home to Face 3 landed on Face 5. Nothing headless has a mouse to show it.
export function steerWindow(face, { onData, write, onDone = () => {} }) {
  let seen = false;
  let settle = null;
  let deadline = null;
  let cancelled = false;
  const keys = steerKeys(face);
  const control = {
    typing: false,
    stop() {
      cancelled = true;
      control.typing = false;
      clearTimeout(settle);
      clearTimeout(deadline);
      unsubscribe();
    },
  };

  const type = (index) => {
    if (cancelled) return;
    write(keys[index]);
    if (index === keys.length - 1) {
      // Enter is written: the window is home, and the keyboard is its viewers' again.
      control.typing = false;
      onDone();
      return;
    }
    setTimeout(() => type(index + 1), KEY_GAP_MS).unref?.();
  };
  const go = () => {
    if (cancelled || !seen) return;
    clearTimeout(settle);
    clearTimeout(deadline);
    seen = false;
    unsubscribe();
    control.typing = true;
    type(0);
  };

  const unsubscribe = onData((chunk) => {
    if (!seen && !String(chunk).includes(ALT_SCREEN)) return;
    if (!seen) {
      seen = true;
      deadline = setTimeout(go, SETTLE_MAX_MS);
      deadline.unref?.();
    }
    clearTimeout(settle);
    settle = setTimeout(go, SETTLE_MS);
    settle.unref?.();
  });

  return control;
}

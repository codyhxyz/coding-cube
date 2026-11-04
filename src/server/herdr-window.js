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
const SETTLE_MS = 250;
const SETTLE_MAX_MS = 3000;
const KEY_GAP_MS = 120;

// Watches a fresh client's output and, once it has drawn its first screen, types the
// keys that take it home. Returns a function that cancels a steer still pending.
//
// The alternate screen is the client saying it has taken the terminal; the settle after
// it waits out the first full paint, so the prefix lands on a client that is listening.
export function steerWindow(face, { onData, write, onDone = () => {} }) {
  let seen = false;
  let settle = null;
  let deadline = null;
  let cancelled = false;
  const keys = steerKeys(face);

  const type = (index) => {
    if (cancelled) return;
    if (index >= keys.length) {
      onDone();
      return;
    }
    write(keys[index]);
    setTimeout(() => type(index + 1), KEY_GAP_MS).unref?.();
  };
  const go = () => {
    if (cancelled || !seen) return;
    clearTimeout(settle);
    clearTimeout(deadline);
    seen = false;
    unsubscribe();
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

  return () => {
    cancelled = true;
    clearTimeout(settle);
    clearTimeout(deadline);
    unsubscribe();
  };
}

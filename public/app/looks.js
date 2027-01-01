// What the cube is made of. index.html puts the look's id on <html> before the first paint;
// styles.css draws it from there, and this is the part a stylesheet cannot reach.
//
// Programs pick their colours for a dark terminal and cannot be told otherwise, so every look
// keeps a dark palette here. On the two light ones styles.css turns the drawn terminal
// inside out, which makes a program's green a dark green ink instead of a pale one.

const LOOK_KEY = 'coding-cube.look';

const palette = (foreground, cursor) => ({
  // In hex: xterm takes the word `transparent` for a mistake and paints black.
  background: '#00000000',
  foreground,
  cursor,
  cursorAccent: '#0b0e12',
  selectionBackground: '#ffffff2e',
  black: '#1b1f27',
  red: '#ff6b5e',
  green: '#5fd7a0',
  yellow: '#f0c76a',
  blue: '#6fa8ff',
  magenta: '#b99bff',
  cyan: '#64c7e8',
  white: '#d5dbe4',
  brightBlack: '#7d8795',
  brightRed: '#ff8d80',
  brightGreen: '#86e8ba',
  brightYellow: '#ffdc8c',
  brightBlue: '#94c0ff',
  brightMagenta: '#d0b9ff',
  brightCyan: '#8fdcf5',
  brightWhite: '#ffffff',
});

export const LOOKS = {
  // The cube is a drawing: one ink, and names that lie on the lines.
  hairline: { name: 'Hairline', ground: '#cfdce0', font: 'Spline Sans Mono', weight: 400, bold: 650, theme: palette('#e6f2f7', '#e6f2f7') },
  // A dark block standing in a dark room, under one lamp.
  graphite: { name: 'Graphite', ground: '#1c1c1c', font: 'Overpass Mono', weight: 400, bold: 700, theme: palette('#ececec', '#ececec') },
  // Paper with one lamp inside. The words are ink.
  lantern: { name: 'Lantern', ground: '#040302', font: 'Commit Mono', weight: 400, bold: 700, theme: palette('#eadfd8', '#eadfd8') },
  // Solid glass. The far side shows through.
  clear: { name: 'Clear', ground: '#010203', font: 'Commit Mono', weight: 400, bold: 700, theme: palette('#eef3fa', '#eef3fa') },
};

const root = document.documentElement;
const darkness = matchMedia('(prefers-color-scheme: dark)');

export const currentLook = () => ({ id: root.dataset.look, ...LOOKS[root.dataset.look] });

// Until somebody chooses, the cube is light or dark with the computer it is on.
darkness.addEventListener('change', () => {
  if (!saved()) root.dataset.look = darkness.matches ? 'graphite' : 'hairline';
});

export function onLook(listener) {
  new MutationObserver(() => listener(currentLook())).observe(root, { attributeFilter: ['data-look'] });
}

export function chooseLook(id) {
  try {
    localStorage.setItem(LOOK_KEY, id);
  } catch {
    // Private browsing: the choice lasts until reload.
  }
  root.dataset.look = id;
}

function saved() {
  try {
    return localStorage.getItem(LOOK_KEY);
  } catch {
    return null;
  }
}

// What a grid on the cube is made of. A source is anything with
//
//   cols, rows
//   read(put)   put(x, y, chars, width, fg, bg, style) for every cell that is not blank
//   cursor()    { x, y, shape } or null
//   onChange    called by the source after its cells change; the engine assigns it
//   held        true while the cells are half way through a change, and not for showing
//
// Colours are packed 0xAABBGGRR, and 0 means the default.

export const STYLE = { BOLD: 1, ITALIC: 2, UNDERLINE: 4, STRIKE: 8, OVERLINE: 16, DIM: 32 };
export const CURSOR = { OUTLINE: 1, BAR: 2, UNDERLINE: 3 };

const LONGEST_UPDATE_MS = 1000; // xterm's own limit on a program that never finishes one

export const pack = (rgb) => (0xff000000 | ((rgb & 0xff) << 16) | (rgb & 0xff00) | ((rgb >> 16) & 0xff)) >>> 0;
const hex = (text) => pack(Number.parseInt(text.slice(1, 7), 16));

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

/** The 256 colours an xterm theme describes: its own sixteen, the 6x6x6 cube, the greys. */
export function palette(theme) {
  const level = (step) => (step ? 55 + step * 40 : 0);
  return [
    ...ANSI.map((name) => hex(theme[name])),
    ...ANSI.map((name) => hex(theme[`bright${name[0].toUpperCase()}${name.slice(1)}`])),
    ...Array.from({ length: 216 }, (_, i) => pack((level(Math.floor(i / 36)) << 16) | (level(Math.floor(i / 6) % 6) << 8) | level(i % 6))),
    ...Array.from({ length: 24 }, (_, i) => pack((8 + i * 10) * 0x010101)),
  ];
}

/** The visible screen of an xterm.js Terminal, which does not have to be open()ed. */
export function xtermSource(term, theme) {
  const colours = palette(theme);
  const foreground = hex(theme.foreground);
  // Only inverse video paints this: a default background is left to the glass behind it.
  const background = hex(theme.background);
  const ink = (rgb, indexed, value, brighten) => (rgb ? pack(value) : indexed ? colours[brighten && value < 8 ? value + 8 : value] : 0);
  let overdue = false;
  let deadline = 0;
  const source = {
    onChange: () => {},
    get held() { return term.modes.synchronizedOutputMode && !overdue; },
    get cols() { return term.cols; },
    get rows() { return term.rows; },
    read(put) {
      const buffer = term.buffer.active;
      const cell = buffer.getNullCell();
      for (let y = 0; y < term.rows; y += 1) {
        const line = buffer.getLine(buffer.viewportY + y);
        if (!line) continue;
        for (let x = 0; x < term.cols; x += 1) {
          line.getCell(x, cell);
          const width = cell.getWidth();
          if (!width) continue; // the second half of a wide character
          const bold = cell.isBold() !== 0;
          const inverse = cell.isInverse() !== 0;
          // Bold brightens what the text ends up drawn in, which is not always what it was set
          // to: xterm's drawBoldTextInBrightColors comes after inverse video.
          const front = (brighten) => ink(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor(), brighten);
          const back = (brighten) => ink(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor(), brighten);
          const fg = inverse ? back(bold) || background : front(bold) || foreground;
          const bg = inverse ? front(false) || foreground : back(false);
          const style = (bold && STYLE.BOLD)
            | (cell.isItalic() && STYLE.ITALIC)
            | (cell.isUnderline() && STYLE.UNDERLINE)
            | (cell.isStrikethrough() && STYLE.STRIKE)
            | (cell.isOverline() && STYLE.OVERLINE)
            | (cell.isDim() && STYLE.DIM);
          const chars = cell.isInvisible() ? '' : cell.getChars();
          if (chars || bg || style) put(x, y, chars, width, fg, bg, style);
        }
      }
    },
    cursor() {
      const { cursorX, cursorY, baseY, viewportY } = term.buffer.active;
      const y = baseY + cursorY - viewportY;
      // Not in the public API, and there is no other way to know it for a terminal that hid
      // its cursor before this was looking.
      if (term._core.coreService.isCursorHidden || y >= term.rows) return null;
      return { x: Math.min(cursorX, term.cols - 1), y, shape: CURSOR.OUTLINE };
    },
    dispose() {
      clearTimeout(deadline);
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
  const changed = () => source.onChange();
  const finished = (params) => {
    if (!params.includes(2026)) return false;
    clearTimeout(deadline);
    [deadline, overdue] = [0, false];
    return false;
  };
  const started = (params) => {
    if (params.includes(2026)) {
      deadline ||= setTimeout(() => {
        overdue = true;
        changed();
      }, LONGEST_UPDATE_MS);
    }
    return false;
  };
  // Programs ask what colours they are on before choosing their own. An xterm answers once it
  // is open()ed, and until then it is up to this.
  const answer = (code, colour) => {
    const [r, g, b] = [colour, colour >> 8, colour >> 16].map((value) => (value & 255).toString(16).padStart(2, '0').repeat(2));
    term.input(`\x1b]${code};rgb:${r}/${g}/${b}\x1b\\`, false);
  };
  const special = [foreground, background, hex(theme.cursor)];
  const asked = (first) => (data) => {
    if (!term.element) data.split(';').forEach((part, i) => part === '?' && special[first + i] && answer(10 + first + i, special[first + i]));
    return false;
  };
  const askedIndexed = (data) => {
    const parts = data.split(';');
    if (!term.element) parts.forEach((part, i) => part === '?' && colours[parts[i - 1]] && answer(`4;${parts[i - 1]}`, colours[parts[i - 1]]));
    return false;
  };
  const subscriptions = [
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, started),
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, finished),
    ...[0, 1, 2].map((first) => term.parser.registerOscHandler(10 + first, asked(first))),
    term.parser.registerOscHandler(4, askedIndexed),
    term.onWriteParsed(changed),
    term.onScroll(changed),
    term.onResize(changed),
  ];
  return source;
}

/** A grid fed whole rows, for a gateway that sends changed rows instead of terminal output. */
export function rowSource({ cols, rows }) {
  const lines = Array.from({ length: rows }, () => []);
  let cursor = null;
  return {
    cols,
    rows,
    onChange: () => {},
    /** `cells` run left to right: { chars, width = 1, fg, bg = 0, style = 0 }. */
    setRow(y, cells) {
      if (!lines[y]) throw new RangeError(`row ${y} is outside a grid of ${rows}`);
      lines[y] = cells;
      this.onChange();
    },
    setCursor(next) {
      cursor = next;
      this.onChange();
    },
    read(put) {
      lines.forEach((cells, y) => {
        let x = 0;
        for (const { chars, width = 1, fg, bg = 0, style = 0 } of cells) {
          put(x, y, chars, width, fg, bg, style);
          x += width;
        }
      });
    },
    cursor: () => cursor,
  };
}

// What a grid on the cube is made of. A source is anything with
//
//   cols, rows
//   read(put)   put(x, y, chars, width, fg, bg, style) for every cell that is not blank
//   cursor()    { x, y, shape } or null
//   onChange    called by the source after its cells change; the engine assigns it
//
// Colours are packed 0xAABBGGRR, and 0 means the default.

export const STYLE = { BOLD: 1, ITALIC: 2, UNDERLINE: 4, STRIKE: 8, OVERLINE: 16, DIM: 32 };
export const CURSOR = { BLOCK: 1, OUTLINE: 2, BAR: 3, UNDERLINE: 4 };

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
  let cursorHidden = false;
  const source = {
    onChange: () => {},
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
          let fg = foreground;
          if (cell.isFgRGB()) fg = pack(cell.getFgColor());
          else if (cell.isFgPalette()) {
            const index = cell.getFgColor();
            fg = colours[bold && index < 8 ? index + 8 : index]; // xterm's drawBoldTextInBrightColors
          }
          let bg = 0;
          if (cell.isBgRGB()) bg = pack(cell.getBgColor());
          else if (cell.isBgPalette()) bg = colours[cell.getBgColor()];
          if (inverse) [fg, bg] = [bg || background, fg];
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
      if (cursorHidden || y >= term.rows) return null;
      return { x: Math.min(cursorX, term.cols - 1), y, shape: CURSOR.OUTLINE };
    },
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
  // xterm's public API does not say whether the cursor is hidden, so read DECTCEM as it goes by.
  const cursorMode = (hidden) => (params) => {
    if (params.includes(25)) cursorHidden = hidden;
    return false;
  };
  const changed = () => source.onChange();
  const subscriptions = [
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, cursorMode(false)),
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, cursorMode(true)),
    term.parser.registerEscHandler({ final: 'c' }, () => cursorMode(false)([25])),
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

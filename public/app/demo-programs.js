import { isPageActive } from './activity.js';

// What runs on the faces before anybody attaches a computer. Every one of these computes
// what it draws, here in the page: nothing is a recording and nothing pretends to be a
// machine. Any key stops one and leaves a prompt.

const FRAME_MS = 100;
const GREEN = '\x1b[38;2;79;216;154m';
const DEEP = '\x1b[38;2;47;128;88m';
const PALE = '\x1b[38;2;222;236;228m';
const DIM = '\x1b[38;5;245m';
const OFF = '\x1b[0m';

/** Which program each face opens on, by face index. Later faces open on a prompt. */
export const OPENING = ['help', 'maze', 'sort', 'life', 'clock', 'primes'];

export const programs = {
  /** Conway's Game of Life, two cells to a character. It reseeds once it stops changing. */
  life: fullScreen(async function* life(size) {
    let { cols, rows } = size();
    let cells = seed(cols, rows * 2);
    let seen = [];
    for (;;) {
      const now = size();
      if (now.cols !== cols || now.rows !== rows) {
        ({ cols, rows } = now);
        cells = seed(cols, rows * 2);
      }
      yield Array.from({ length: rows }, (_, row) => {
        let line = '';
        for (let x = 0; x < cols; x += 1) {
          line += ' ▀▄█'[cells[row * 2 * cols + x] + 2 * cells[(row * 2 + 1) * cols + x]];
        }
        return GREEN + line;
      });
      cells = generation(cells, cols, rows * 2);
      const mark = cells.reduce((hash, cell, index) => (cell ? (hash * 31 + index) | 0 : hash), 7);
      if (seen.includes(mark)) cells = seed(cols, rows * 2);
      seen = [mark, ...seen].slice(0, 6);
    }
  }),

  /** The time, as large as the face allows. */
  clock: fullScreen(async function* clock(size) {
    for (;;) {
      const { cols, rows } = size();
      const text = new Date().toTimeString().slice(0, 5);
      const wide = [...text].reduce((sum, character) => sum + GLYPHS[character][0].length + 1, -1);
      const scale = Math.max(1, Math.min(Math.floor((cols - 4) / (wide * 2)), Math.floor((rows - 4) / 5)));
      const art = GLYPHS['0'].flatMap((_, line) => {
        const drawn = [...text].map((character) => GLYPHS[character][line]).join(' ');
        const stretched = [...drawn].map((dot) => (dot === '#' ? '█' : ' ').repeat(scale * 2)).join('');
        return Array(scale).fill(stretched);
      });
      const seconds = Math.round((new Date().getSeconds() / 59) * art[0].length);
      yield center([
        ...art.map((line) => PALE + line),
        '',
        GREEN + '▄'.repeat(seconds) + DEEP + '▄'.repeat(art[0].length - seconds),
      ], art[0].length, cols, rows);
    }
  }),

  /** A shell sort, one swap to a frame. */
  sort: fullScreen(async function* sort(size) {
    for (;;) {
      const { cols, rows } = size();
      const count = Math.max(4, Math.floor((cols - 2) / 2));
      const tall = Math.max(4, rows - 4);
      const values = Array.from({ length: count }, (_, index) => (index + 1) / count).sort(() => Math.random() - 0.5);
      let swaps = 0;
      const draw = (hot = -1) => [
        '',
        ...Array.from({ length: tall }, (_, row) => ` ${values.map((value, index) => {
          const eighths = Math.round(value * tall * 8) - (tall - 1 - row) * 8;
          return (index === hot ? PALE : GREEN) + ' ▁▂▃▄▅▆▇█'[Math.max(0, Math.min(8, eighths))] + ' ';
        }).join('')}`),
        '',
        ` ${DIM}shell sort, ${count} values, ${swaps} swaps`,
      ];
      for (let gap = count >> 1; gap > 0; gap >>= 1) {
        for (let start = gap; start < count; start += 1) {
          for (let at = start; at >= gap && values[at - gap] > values[at]; at -= gap) {
            [values[at - gap], values[at]] = [values[at], values[at - gap]];
            swaps += 1;
            yield draw(at - gap);
          }
        }
      }
      for (let hold = 0; hold < 25; hold += 1) yield draw();
    }
  }),

  /** Carves a maze, then solves it. */
  maze: fullScreen(async function* maze(size) {
    for (;;) {
      const { cols, rows } = size();
      const width = Math.floor((Math.floor(cols / 2) - 1) / 2) * 2 + 1;
      const height = Math.floor((rows - 1) / 2) * 2 + 1;
      const grid = Array.from({ length: height }, () => Array(width).fill(0));
      const draw = () => grid.map((line) => line.map((cell) => [`${DEEP}██`, '  ', `${GREEN}██`, `${PALE}██`][cell]).join(''));
      const steps = (x, y, stride) => [[stride, 0], [-stride, 0], [0, stride], [0, -stride]]
        .map(([dx, dy]) => [x + dx, y + dy])
        .filter(([nx, ny]) => nx > 0 && ny > 0 && nx < width - 1 && ny < height - 1);

      const trail = [[1, 1]];
      grid[1][1] = 1;
      for (let step = 0; trail.length; step += 1) {
        const [x, y] = trail.at(-1);
        const open = steps(x, y, 2).filter(([nx, ny]) => !grid[ny][nx]);
        if (!open.length) {
          trail.pop();
          continue;
        }
        const [nx, ny] = open[Math.floor(Math.random() * open.length)];
        grid[(y + ny) / 2][(x + nx) / 2] = 1;
        grid[ny][nx] = 1;
        trail.push([nx, ny]);
        if (step % 5 === 0) yield draw();
      }

      const from = new Map([['1,1', null]]);
      const queue = [[1, 1]];
      for (let step = 0; queue.length; step += 1) {
        const [x, y] = queue.shift();
        grid[y][x] = 2;
        if (x === width - 2 && y === height - 2) break;
        for (const next of steps(x, y, 1)) {
          if (!grid[next[1]][next[0]] || from.has(String(next))) continue;
          from.set(String(next), [x, y]);
          queue.push(next);
        }
        if (step % 6 === 0) yield draw();
      }
      for (let at = [width - 2, height - 2]; at; at = from.get(String(at))) grid[at[1]][at[0]] = 3;
      for (let hold = 0; hold < 40; hold += 1) yield draw();
    }
  }),

  /** Prime numbers, in order, until stopped. */
  async primes(_args, { term, println, signal }) {
    const found = [];
    let line = '';
    for (let number = 2; !signal.aborted; number += 1) {
      if (found.some((prime) => prime * prime <= number && number % prime === 0)) continue;
      found.push(number);
      const cell = String(number).padStart(8);
      if (line.length + cell.length > term.cols - 1) {
        println(GREEN + line + OFF);
        line = '';
        await pause(FRAME_MS * 3, signal);
      }
      line += cell;
    }
  },
};

// Draws a generator's frames over the whole terminal. The shell puts a `fullScreen` program
// on the alternate screen, so stopping it brings back the prompt and what was above it.
function fullScreen(frames) {
  return Object.assign(async (_args, { term, signal }) => {
    const size = () => ({ cols: term.cols, rows: term.rows });
    for await (const lines of frames(size)) {
      if (signal.aborted) break;
      term.write(`\x1b[H${lines.slice(0, term.rows).map((line) => `${line}${OFF}\x1b[K`).join('\r\n')}\x1b[J`);
      await pause(FRAME_MS, signal);
      if (signal.aborted) break;
    }
  }, { fullScreen: true });
}

/** Waits out `ms`, and then for as long as nobody is looking at the page. */
async function pause(ms, signal) {
  do {
    await new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done);
    });
  } while (!signal.aborted && !isPageActive());
}

function center(lines, width, cols, rows) {
  const left = ' '.repeat(Math.max(0, Math.floor((cols - width) / 2)));
  return [...Array(Math.max(0, Math.floor((rows - lines.length) / 2))).fill(''), ...lines.map((line) => left + line)];
}

function seed(width, height) {
  return Uint8Array.from({ length: width * height }, () => (Math.random() < 0.28 ? 1 : 0));
}

function generation(cells, width, height) {
  const next = new Uint8Array(cells.length);
  for (let y = 0; y < height; y += 1) {
    const above = ((y + height - 1) % height) * width;
    const here = y * width;
    const below = ((y + 1) % height) * width;
    for (let x = 0; x < width; x += 1) {
      const left = (x + width - 1) % width;
      const right = (x + 1) % width;
      const around = cells[above + left] + cells[above + x] + cells[above + right]
        + cells[here + left] + cells[here + right]
        + cells[below + left] + cells[below + x] + cells[below + right];
      next[here + x] = around === 3 || (around === 2 && cells[here + x]) ? 1 : 0;
    }
  }
  return next;
}

const GLYPHS = {
  0: ['###', '# #', '# #', '# #', '###'],
  1: ['## ', ' # ', ' # ', ' # ', '###'],
  2: ['###', '  #', '###', '#  ', '###'],
  3: ['###', '  #', '###', '  #', '###'],
  4: ['# #', '# #', '###', '  #', '  #'],
  5: ['###', '#  ', '###', '  #', '###'],
  6: ['###', '#  ', '###', '# #', '###'],
  7: ['###', '  #', '  #', '  #', '  #'],
  8: ['###', '# #', '###', '# #', '###'],
  9: ['###', '# #', '###', '  #', '###'],
  ':': [' ', '#', ' ', '#', ' '],
};

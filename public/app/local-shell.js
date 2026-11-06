// A real, typeable shell that runs in the page itself, so a terminal is never
// dead. It prints nothing it was not asked to print: connection state and setup
// live in the interface, not in the scrollback.

export function createLocalShell({ term, facet, commands }) {
  let line = '';
  let cursor = 0;
  const history = [];
  let historyIndex = 0;
  let disposed = false;

  const prompt = () => `\x1b[38;5;245m${facet.name.toLowerCase()}\x1b[0m $ `;
  const write = (text) => term.write(text);
  const newline = () => write('\r\n');

  const render = () => {
    // Redraw from the prompt so edits mid-line stay correct.
    write(`\r\x1b[K${prompt()}${line}`);
    const back = line.length - cursor;
    if (back > 0) write(`\x1b[${back}D`);
  };

  const println = (text = '') => {
    write(`\r\x1b[K${text}\r\n`);
  };

  const runLine = async (input) => {
    const [name, ...args] = input.trim().split(/\s+/);
    if (!name) return;
    history.push(input);
    historyIndex = history.length;
    const command = commands[name];
    if (!command) {
      println(`\x1b[31m${name}: not found\x1b[0m  — try \x1b[1mhelp\x1b[0m`);
      return;
    }
    try {
      await command(args, { println, term });
    } catch (error) {
      println(`\x1b[31m${error.message}\x1b[0m`);
    }
  };

  const onData = term.onData(async (data) => {
    if (disposed) return;
    for (const chunk of splitKeys(data)) {
      if (chunk === '\r' || chunk === '\n') {
        newline();
        const input = line;
        line = '';
        cursor = 0;
        await runLine(input);
        render();
      } else if (chunk === '\x7f' || chunk === '\b') {
        if (cursor > 0) {
          line = line.slice(0, cursor - 1) + line.slice(cursor);
          cursor -= 1;
          render();
        }
      } else if (chunk === '\x03') {
        write('^C');
        newline();
        line = '';
        cursor = 0;
        render();
      } else if (chunk === '\x15') {
        line = line.slice(cursor);
        cursor = 0;
        render();
      } else if (chunk === '\x01' || chunk === 'home') {
        cursor = 0;
        render();
      } else if (chunk === '\x05' || chunk === 'end') {
        cursor = line.length;
        render();
      } else if (chunk === 'delete' || chunk === '\x04') {
        if (cursor < line.length) {
          line = line.slice(0, cursor) + line.slice(cursor + 1);
          render();
        }
      } else if (chunk === '\x1b[D') {
        if (cursor > 0) { cursor -= 1; render(); }
      } else if (chunk === '\x1b[C') {
        if (cursor < line.length) { cursor += 1; render(); }
      } else if (chunk === '\x1b[A' || chunk === '\x1b[B') {
        if (!history.length) continue;
        historyIndex = clamp(historyIndex + (chunk === '\x1b[A' ? -1 : 1), 0, history.length);
        line = history[historyIndex] || '';
        cursor = line.length;
        render();
      } else if (chunk.length === 1 && chunk >= ' ') {
        line = line.slice(0, cursor) + chunk + line.slice(cursor);
        cursor += chunk.length;
        render();
      }
    }
  });

  render();

  return {
    println(text) {
      if (!disposed) println(text);
    },
    reprompt() {
      if (!disposed) render();
    },
    dispose() {
      disposed = true;
      onData.dispose();
    },
  };
}

// Pasted or fast input arrives as one string; escape sequences must stay whole, or the
// tail of one — Delete's `[3~`, Home's `OH` — lands in the line as text. A whole CSI
// (ESC [ params final), SS3 (ESC O x) or Alt chord (ESC x) is one key, and the ones this
// editor knows are folded onto a single spelling.
const KEY_ALIASES = {
  '\x1bOA': '\x1b[A', '\x1bOB': '\x1b[B', '\x1bOC': '\x1b[C', '\x1bOD': '\x1b[D',
  '\x1b[H': 'home', '\x1bOH': 'home', '\x1b[1~': 'home', '\x1b[7~': 'home',
  '\x1b[F': 'end', '\x1bOF': 'end', '\x1b[4~': 'end', '\x1b[8~': 'end',
  '\x1b[3~': 'delete',
};

export function splitKeys(data) {
  const keys = [];
  for (let i = 0; i < data.length; i += 1) {
    if (data[i] !== '\x1b' || i + 1 >= data.length) {
      keys.push(data[i]);
      continue;
    }
    let end = i + 1;
    if (data[end] === '[') {
      end += 1;
      while (end < data.length && !/[\x40-\x7e]/.test(data[end])) end += 1;
    } else if (data[end] === 'O') {
      end += 1;
    }
    const key = data.slice(i, end + 1);
    keys.push(KEY_ALIASES[key] || key);
    i = end;
  }
  return keys;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

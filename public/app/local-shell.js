import { programs } from './demo-programs.js';

// A real, typeable shell that runs in the page itself, so a terminal is never
// dead. Connection state and setup live in the interface, not in the scrollback.

// What the demo shell can do. Each one computes its answer; none pretends there is a
// filesystem or a machine behind it, because there is not one.
export function demoCommands() {
  return {
    help(_args, { println }) {
      println('  life     cells that live and die by their neighbours');
      println('  maze     carve a maze, then solve it');
      println('  sort     watch a shell sort');
      println('  clock    the time, large');
      println('  primes   count primes until you stop it');
      println('  echo     print its arguments');
      println('  date     the time here');
      println('  history  what you have typed on this face');
      println('  clear    clear this terminal');
      println();
      println('  Any key stops a program.');
      println('  Attach a computer to get a full shell here.');
      println();
    },
    echo(args, { println }) {
      println(args.join(' '));
    },
    date(_args, { println }) {
      println(new Date().toString());
    },
    history(_args, { println, history }) {
      history.forEach((entry, index) => println(`${String(index + 1).padStart(5)}  ${entry}`));
    },
    clear(_args, { term }) {
      term.write('\x1b[2J\x1b[H');
    },
    ...programs,
  };
}

const ENTER_SCREEN = '\x1b[?1049h\x1b[?25l';
const LEAVE_SCREEN = '\x1b[?1049l\x1b[?25h';

export function createLocalShell({ term, facet, commands = demoCommands() }) {
  let line = '';
  let cursor = 0;
  const history = [];
  let historyIndex = 0;
  let disposed = false;
  // The command in the foreground: how to stop it, and when the prompt is back.
  let running = null;

  const prompt = () => `\x1b[38;5;245m${facet.name.toLowerCase().replace(' ', '-')}\x1b[0m $ `;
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
    const [name, ...args] = words(input);
    if (!name) return;
    history.push(input);
    historyIndex = history.length;
    const command = commands[name];
    // Not red: whoever typed this did nothing wrong, the demo just does not have it.
    if (!command) {
      println(`\x1b[38;5;245m${name} is not in this shell. Try\x1b[0m \x1b[1mhelp\x1b[0m`);
      return;
    }
    const { signal } = running;
    if (command.fullScreen) write(ENTER_SCREEN);
    try {
      await command(args, { println: (text) => { if (!disposed) println(text); }, term, history: [...history], signal });
    } catch (error) {
      if (!disposed) println(`\x1b[31m${error.message}\x1b[0m`);
    }
    // dispose() has already left the alternate screen, and the terminal now belongs to
    // whatever replaced this shell.
    if (command.fullScreen && !disposed) write(LEAVE_SCREEN);
  };

  const execute = (input) => {
    const controller = new AbortController();
    running = { signal: controller.signal, stop: () => controller.abort(), fullScreen: Boolean(commands[words(input)[0]]?.fullScreen) };
    running.done = runLine(input).then(() => {
      running = null;
      if (!disposed) render();
    });
    return running.done;
  };

  const onData = term.onData(async (data) => {
    if (disposed) return;
    for (const chunk of splitKeys(data)) {
      if (running) {
        // Any key stops a program. One that types something is kept, so a visitor who
        // clicks a busy face and types `ls` gets `ls`.
        running.stop();
        await running.done;
        if (disposed) return;
        if (chunk.length !== 1 || chunk < ' ' || chunk === '\x7f') continue;
      }
      if (chunk === '\r' || chunk === '\n') {
        newline();
        const input = line;
        line = '';
        cursor = 0;
        await execute(input);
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
    /** Runs a command as though it had been typed here. */
    run(input) {
      if (disposed || running || line) return;
      line = input;
      cursor = input.length;
      render();
      newline();
      line = '';
      cursor = 0;
      execute(input);
    },
    dispose() {
      if (running?.fullScreen) write(LEAVE_SCREEN);
      disposed = true;
      running?.stop();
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

// Shell-style word splitting, enough that `echo "a  b"` is one argument: quotes group and
// are removed, and adjacent pieces (`a"b c"`) join into one word.
export function words(input) {
  const result = [];
  for (const match of input.matchAll(/(?:"([^"]*)"|'([^']*)'|([^\s"']+))+/g)) {
    result.push(match[0].replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single));
  }
  return result;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

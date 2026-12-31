// What happens on the cube in each shot of Things Will Be Different. t is seconds since the shot's first frame.
// Every face keeps one job for the whole film: Fore is the agent you talk to, Starboard the one that reviews,
// Aft watches production, Port has the diff, Crown the tests, Keel the long job.
import { ease, out, mix } from './cube.mjs';
const PULSE = 0.2491; // the strings play four of these to a beat
const [FORE, AFT, STAR, PORT, CROWN, KEEL] = [0, 1, 2, 3, 4, 5];
const c = (hex, s) => `\x1b[38;2;${rgb(hex)}m${s}\x1b[39m`, bg = (hex, s) => `\x1b[48;2;${rgb(hex)}m${s}\x1b[49m`, rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(';');
const bold = (s) => `\x1b[1m${s}\x1b[22m`;
const G = '#3ddc97', R = '#ff5d5d', Y = '#ffd166', B = '#6cb6ff', V = '#c792ea', C = '#4fd6e8', DIM = '#66768a', W = '#eef3f9', AMBER = '#ffb000';
const you = (s) => `${c(B, '❯')} ${c(W, bold(s))}`, says = (s) => c(Y, s), CUR = '\x1b[7m \x1b[27m';
const type = (s, t, t0, cps = 16) => s.slice(0, Math.max(0, Math.floor((t - t0) * cps)));
const clamp = (x) => Math.max(0, Math.min(1, x)), snap = (t, t0, d) => out((t - t0) / d), slide = (t, t0, t1) => ease((t - t0) / (t1 - t0));
const flat = (rx, ry, s, x = 0, y = 0) => ({ rx, ry, s, x, y });
const blank = () => [''];

// Pictures, two square pixels to a character.
const canvas = (w, h) => { const p = Array.from({ length: h }, () => Array(w).fill(null)); return { w, h, p, set(x, y, col) { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < w && y < h) p[y][x] = col; },
  rect(x, y, a, b, col) { for (let j = 0; j < b; j++) for (let i = 0; i < a; i++) this.set(x + i, y + j, col); },
  lines() { const L = []; for (let y = 0; y < h; y += 2) { let s = ''; for (let x = 0; x < w; x++) { const u = p[y][x], d = p[y + 1]?.[x] ?? null;
    s += u === d ? (u ? `\x1b[48;2;${rgb(u)}m ` : '\x1b[49m ') : !u ? `\x1b[49;38;2;${rgb(d)}m▄` : !d ? `\x1b[49;38;2;${rgb(u)}m▀` : `\x1b[48;2;${rgb(u)};38;2;${rgb(d)}m▄`; } L.push(s + '\x1b[0m'); } return L; } }; };
const FONT = { A: '01110 10001 10001 11111 10001 10001 10001', C: '01111 10000 10000 10000 10000 10000 01111', D: '11110 10001 10001 10001 10001 10001 11110', X: '10001 10001 01010 00100 01010 10001 10001', E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000', G: '01111 10000 10000 10011 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001', I: '111 010 010 010 010 010 111', L: '10000 10000 10000 10000 10000 10000 11111', N: '10001 11001 10101 10101 10011 10001 10001', O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000', R: '11110 10001 10001 11110 10100 10010 10001', S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100', V: '10001 10001 10001 10001 10001 01010 00100', Y: '10001 10001 01010 00100 00100 00100 00100', 0: '01110 10001 10011 10101 11001 10001 01110', 1: '010 110 010 010 010 010 111', 7: '11111 00001 00010 00100 01000 01000 01000', 8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110', ' ': '000 000 000 000 000 000 000' };
const glyph = (ch) => FONT[ch].split(' '), width = (s, k = 1) => ([...s].reduce((n, ch) => n + glyph(ch)[0].length + 1, 0) - 1) * k;
const word = (cv, s, x, y, k, col, ky = k) => { for (const ch of s) { const g = glyph(ch); g.forEach((row, j) => [...row].forEach((v, i) => v === '1' && cv.rect(x + i * k, y + j * ky, k, ky, col))); x += (g[0].length + 1) * k; } };
const poster = (n, s, k, col, ky = k) => { const cv = canvas(n.C, n.R * 2); word(cv, s, Math.floor((n.C - width(s, k)) / 2), 2 * Math.floor((n.R * 2 - 7 * ky) / 4), k, col, ky); return cv.lines(); };
const center = (n, s, len) => ' '.repeat(Math.max(0, Math.floor((n.C - len) / 2))) + s;
const middle = (n, lines) => [...Array(Math.max(0, Math.floor((n.R - lines.length) / 2))).fill(''), ...lines];

// The jobs, for whichever faces a shot is not about.
const tests = (n, t, bad) => ['', ...['tables', 'lists', 'links', 'code', 'quotes', 'headings', 'images', 'breaks'].slice(0, Math.max(2, n.R - 4)).map((s, i) => ` ${bad && i === 2 ? c(R, '✗') : c(G, '✓')} ${bad && i === 2 ? c(R, s) : s}`), '', bad ? ' ' + c(R, bold('1 failing')) : ' ' + c(G, bold('all passing'))];
const diff = (n) => ['', ` ${c(DIM, 'src/links.js')}`, '', c(DIM, '  function close(text) {'), bg('#4a1a20', c(R, '- if (done = true)'.padEnd(n.C))), bg('#123d2a', c(G, '+ if (done === true)'.padEnd(n.C))), c(DIM, '    return text'), c(DIM, '  }')];
const watch = (n, t) => { const cv = canvas(n.C, Math.max(8, (n.R - 4) * 2)); for (let x = 0; x < cv.w; x++) { const v = .5 + .28 * Math.sin((x + t * 14) * .22) + .16 * Math.sin((x + t * 14) * .61); for (let y = 0; y < cv.h; y++) if (y >= cv.h * (1 - v)) cv.set(x, y, y - cv.h * (1 - v) < 1 ? C : '#0f3c48'); } return ['', ` ${c(DIM, 'production')}  ${c(G, 'quiet')}`, '', ...cv.lines()]; };
const review = () => ['', ` ${says('Reviewing the diff.')}`, ` ${says('One question for you.')}`];
const long = (n, t) => { const w = n.C - 4, k = Math.floor(w * clamp(.35 + t * .05)); return ['', ` ${c(DIM, 'the long job')}`, '', '  ' + bg(V, ' '.repeat(k)) + bg('#2a2438', ' '.repeat(w - k))]; };
const jobs = (n, t) => ({ [AFT]: watch(n, t), [STAR]: review(), [PORT]: diff(n), [CROWN]: tests(n, t), [KEEL]: long(n, t) });

const TRAIN = ['      ( )  (  )  (   )', '  ▄▄    ▄▄▄         ▄▄▄▄▄▄▄▄', '  ██▄▄▄▄███▄▄▄▄▄▄▄▄▄██ ▄▄ ██', ' ▄██████████████████████████', ' ▀▀(●)▀▀(●)▀▀(●)▀▀▀▀(●)▀(●)▀'];
/** A strip of text cut out of a picture that runs round the cube, so it leaves one face and enters the next. */
const strip = (row, x, w) => { let s = ''; for (let i = 0; i < w; i++) s += row[x + i] ?? ' '; return s; };
const HOURS = { 0: 1, 1: 6, 2: 6, 3: 1, 14: 5, 15: 6, 16: 4, 17: 8, 18: 6, 19: 1, 20: 1, 21: 3, 23: 2 }; // this repo's first 50 commits, by hour of the day

export const SHOTS = {
  // Two trains go by. One is made of text, because somebody typed sl.
  train: { cube: 214, bleed: true,
    cam: (t) => flat(-13, mix(-46, -28, t / 4.37), 720, -300, 40),
    screens: (t, n) => { const head = mix(n.C * 2 + 2, -30, (t - 1.15) / 2.25), on = t > 1.1 && t < 3.45, smoke = Math.floor(t * 8) % 2 ? '   ' : '';
      const cars = TRAIN.map((r, i) => (i ? r : smoke + r)); const at = (offset) => on ? cars.map((r, i) => c(i ? (i === 4 ? DIM : AMBER) : '#aab6c4', strip(r, offset - Math.round(head), n.C))) : Array(5).fill('');
      const first = type('sl', t, .45, 5), again = type('ls', t, 3.5, 7);
      return { ...jobs(n, t), [FORE]: [` ${you(first)}${t < 1.05 ? CUR : ''}`, ...(t < 3.45 ? ['', ...at(0)] : ['', ` ${you(again)}${t < 3.9 ? CUR : ''}`, '', t > 3.95 ? '  README  src  tests' : ''])], [STAR]: ['', '', ...at(n.C + 1)] }; } },

  // You ask. It says yes. You look up at the tests.
  coaster: { cube: 236, focus: (t) => (t < 1.0 || t > 2.95 ? FORE : null),
    cam: (t) => { const k = slide(t, 1.05, 1.7) - slide(t, 2.35, 2.95); return flat(mix(-7, -74, k), mix(-11, -4, k), mix(800, 760, k), -60, mix(10, 40, k)); },
    pointer: (t) => { const k = slide(t, 1.05, 1.7) - slide(t, 2.35, 2.95); return t > .7 && t < 3.2 ? { x: 1260, y: mix(400, 800, k), down: t > 1.0 && t < 3.0 } : null; },
    screens: (t, n) => ({ ...jobs(n, t),
      [FORE]: ['', ` ${you('are the tests passing?')}`, '', t > .5 ? `  ${says('Yes.')}` : '', '', '', t > 2.95 ? `  ${says(type('I can explain.', t, 2.95, 26))}${CUR}` : ''],
      [CROWN]: middle(n, [bg('#c22f3a', ' '.repeat(n.C)), bg('#c22f3a', ' '.repeat(n.C)), bg('#c22f3a', c('#ffffff', bold(center(n, '✗ 1 failing', 11).padEnd(n.C)))), bg('#c22f3a', ' '.repeat(n.C)), bg('#c22f3a', ' '.repeat(n.C))]) }) },

  // The diagram is a loop, so it goes round the cube. The only way out is up.
  brownstone: { cube: 252, bleed: true,
    cam: (t) => flat(-20, mix(14, -360, ease((t - .85) / 2.35) * .35 + clamp((t - .85) / 2.35) * .65) + (t < .85 ? -8 * t : -6.8 * (1 - clamp((t - .85) / 2.35))), 700, 0, 60),
    screens: (t, n) => { const k = (t - .4) / .57, box = (name, i, col) => { const w = 18, x = Math.floor((n.C - w) / 2), lap = i === 0 && k > 4.6, here = clamp((k - i) * 1.6 + (i ? 0 : .6)), full = n.C, tip = Math.floor(here * full), color = lap ? Y : col;
        const top = ' '.repeat(x) + '╭' + '─'.repeat(w - 2) + '╮', bot = ' '.repeat(x) + '╰' + '─'.repeat(w - 2) + '╯', p = Math.floor((w - 2 - name.length) / 2);
        const left = i || lap ? '─'.repeat(x - 1) + '▶' : ' '.repeat(x), cut = (s) => s.slice(0, lap ? full : tip);
        return [c(color, cut(top)), c(color, cut(left + '│' + ' '.repeat(p) + name + ' '.repeat(w - 2 - p - name.length) + '├' + '─'.repeat(full - x - w))), c(color, cut(bot))]; };
      const y = Math.floor(n.R / 2) - 1, put = (b, up) => [...Array(y).fill('').map((_, i) => (up && i > 1 && k > 1.7 ? ' '.repeat(Math.floor(n.C / 2)) + c(G, i === 2 ? '▲  pass' : '│') : '')), ...b];
      const fore = put(box('WRITE', 0, B)); fore[1] = `  ${you('what are you doing?')}`; fore[2] = t > .3 ? `  ${says('Going in circles.')}` : ''; fore[3] = t > .5 ? `  ${says('I’ll draw it.')}` : ''; if (k > 4.9) fore[y + 4] = center(n, says('Lap 2.'), 6);
      return { [FORE]: fore, [STAR]: put(box('TEST', 1, C), true), [AFT]: put(box('READ THE ERROR', 2, R)), [PORT]: put(box('TRY AGAIN', 3, V)), [CROWN]: poster(n, 'DONE', 1, G), [KEEL]: long(n, t) }; } },

  // The sign in the footage really is missing a letter. Return is the orchestra's first note.
  ferry: { cube: 214, focus: () => FORE, cam: (t) => flat(-7, mix(17, 12, t / 4.27), 560, 500, 235),
    screens: (t, n) => ({ ...jobs(n, t), [FORE]: [` ${you(type('read the sign', t, .5, 18))}${t < 1.35 ? CUR : ''}`, '', t > 1.5 ? `  ${bold('FER Y TERMINAL')}` : '', t > 1.95 ? `     ${c(R, '^')}` : '', t > 2.15 ? `  ${says('1 letter missing.')}` : '', t > 2.75 ? `  ${says('Fix it?')} ${bold(t > 3.8 ? 'y' : '')}${Math.floor(t * 3.2) % 2 && t < 3.8 ? ' ' : CUR}` : ''] }) },
  libertee: { cube: 200, cam: (t) => flat(mix(22, 16, snap(t, 0, .5)), mix(70, 9, snap(t, 0, .42)) - 3 * t, 590, 310, -262),
    screens: (t, n) => { const lit = ['#ffe9a8', AMBER][t % PULSE < .1 ? 0 : 1], r = poster(n, 'R', 2, lit); return { [FORE]: r, [STAR]: r, [AFT]: r, [PORT]: r, [CROWN]: r, [KEEL]: poster(n, 'R', 2, lit) }; } },

  // A split pane is a relationship.
  cathedral: { cube: 262, focus: () => null, cam: (t) => flat(-4, -90 + mix(3, -2, t), 880, 0, 10),
    screens: (t, n) => { const w = Math.floor((n.C - 3) / 2), L = (s, col = W) => c(col, s.padEnd(w)), row = (a, b) => c(DIM, '│') + a + c(DIM, '│') + b + c(DIM, '│');
      const a = t > 0 ? [' I skipped', ' a test.'] : ['', ''], b = t > PULSE * 1.9 ? [' I know.', ''] : ['', ''];
      return { ...jobs(n, t), [STAR]: [c(DIM, '╭') + c(B, '─ writer '.padEnd(w, '─')) + c(DIM, '┬') + c(Y, '─ reviewer '.padEnd(w, '─')) + c(DIM, '╮'), row(L(''), L('')), row(L(''), L('')), row(L(a[0], B), L('')), row(L(a[1], B), L(b[0], Y)), ...Array(Math.max(1, n.R - 7)).fill(row(L(''), L(''))), c(DIM, '╰' + '─'.repeat(w) + '┴' + '─'.repeat(w) + '╯')] }; } },

  // Throw it, and catch the face you want.
  statue: { cube: 236, cam: (t) => { const k = clamp(t / (PULSE * 2)); return flat(mix(-14, -7, k), t < PULSE * 2 ? mix(0, 450, k * (1.6 - .6 * k)) : 450, mix(720, 800, snap(t, PULSE * 2, .15)), -40, 20); },
    focus: (t) => (t >= PULSE * 2 ? PORT : null),
    pointer: (t) => ({ x: mix(700, 1080, out(t / .3)), y: mix(640, 560, out(t / .3)), down: t < .12 || (t > PULSE * 2 - .03 && t < PULSE * 2 + .12) }),
    screens: (t, n) => { const fill = (col) => Array(n.R).fill(bg(col, ' '.repeat(n.C))); return { ...jobs(n, t), [FORE]: fill('#2f6fb5'), [STAR]: fill('#c98a1b'), [AFT]: fill('#17808f'),
      [PORT]: t < PULSE * 2 ? fill('#8a4bb0') : ['', ` ${says(bold('Found it.'))}`, '', '', bg('#7d2530', c('#ffd9dc', bold(' - if (done = true)'.padEnd(n.C)))), '', bg('#1c6b47', c('#d6ffe9', bold(' + if (done === true)'.padEnd(n.C))))] }; } },

  // Ask the terminal about yourself: the bars are this repo's real commits.
  empire: { cube: 396, opacity: .42, cam: (t) => flat(-5, mix(15, 9, t), 800, -330, 0),
    screens: (t, n) => { const cv = canvas(48, (n.R - 5) * 2), hrs = 6 + 24 * clamp(t / (PULSE * 2.6)); for (let h = 0; h < 24; h++) if (h < hrs) { const H = (HOURS[h] || 0) * 4, up = H * out((hrs - h) / 5); for (let y = 0; y < up; y++) cv.rect(h * 2, cv.h - 1 - y, 2, 1, y > 24 ? '#fff0c2' : y > 14 ? '#ffc56b' : '#ff8a4c'); }
      return { [FORE]: [` ${you('when do I work?')}`, '', ...cv.lines(), c(W, '00          06          12          18')] }; } },

  chrysler: { cube: 214, focus: () => FORE, cam: (t) => flat(-6, mix(-14, -9, t), 760, 400, 20),
    screens: (t, n) => ({ ...jobs(n, t), [FORE]: ['', '', ` ${c(R, bold('Delete everything?'))}`, ` ${c(DIM, 'y/N')} ${t > PULSE * 2 ? bold('N') : CUR}`, '', t > PULSE * 3 ? ` ${says(bold('Phew.'))}` : ''] }) },

  // Run out of room, add a side. Nobody else moves.
  flatiron: { cube: 236, faces: (t) => Math.min(10, 7 + Math.floor(t / PULSE + .02)),
    cam: (t) => { const n = Math.min(10, 7 + Math.floor(t / PULSE + .02)), k = Math.floor(t / PULSE + .02); return flat(-24, 360 / (n - 2) + 34 * (1 - snap(t, k * PULSE, .17)), 690, 250, 50); },
    screens: (t, n) => { const D = { 6: ['7', B], 7: ['8', V], 8: ['9', Y], 9: ['10', C] }; return { ...jobs(n, t), [FORE]: ['', ` ${you('more room')}`, '', `  ${says('Sure.')}`], ...Object.fromEntries(Object.entries(D).map(([f, [d, col]]) => [f, poster(n, d, 2, col)])) }; } },

  // Production, with nothing to report.
  ticker: { cube: 262, bleed: true, cam: (t) => flat(-6, mix(-47, -43, t), 1180, -20, 30),
    screens: (t, n) => { const h = n.R * 2, all = canvas(150, h), x = 1, y = Math.floor((h - 7) / 2); word(all, 'NOTHING IS ON FIRE', x, y, 1, AMBER); const off = Math.round(-2 + 41 * clamp(t / .86));
      const part = (o) => { const cv = canvas(n.C, h); for (let j = 0; j < h; j++) for (let i = 0; i < n.C; i++) { const v = all.p[j]?.[i + o + off]; const belt = j >= y - 3 && j < y + 10; cv.p[j][i] = v ?? (belt && j % 2 === i % 2 ? '#1f1500' : null); } return cv.lines(); };
      return { ...jobs(n, t), [FORE]: part(0), [STAR]: part(n.C + 1) }; } },

  // The word is the first generation of Conway's Game of Life.
  getalife: { cube: 262, focus: () => FORE, cam: (t) => flat(-6, mix(13, 8, t), 720, 415, 165),
    screens: (t, n) => { const w = n.C, h = (n.R - 1) * 2; let g = Array.from({ length: h }, () => Array(w).fill(0)), x = Math.floor((w - 21) / 2); const y0 = Math.floor((h - 7) / 2), L = { L: '1000 1000 1000 1000 1000 1000 1111', I: '111 010 010 010 010 010 111', F: '1111 1000 1000 1110 1000 1000 1000', E: '1111 1000 1000 1110 1000 1000 1111' };
      for (const ch of 'LIFE') { L[ch].split(' ').forEach((r, j) => [...r].forEach((v, i) => { g[y0 + j][x + i] = +v; })); x += L[ch].split(' ')[0].length + 2; }
      const gen = Math.max(0, Math.floor((t - PULSE * 1.5) * 20)); for (let s = 0; s < gen; s++) g = g.map((r, j) => r.map((v, i) => { let k = 0; for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) if (a || b) k += g[(j + a + h) % h][(i + b + w) % w]; return +(k === 3 || (v && k === 2)); }));
      const cv = canvas(w, h); g.forEach((r, j) => r.forEach((v, i) => v && cv.set(i, j, gen ? [G, C, Y][(i + j) % 3] : G))); return { ...jobs(n, t), [FORE]: [` ${you('life')}`, ...cv.lines()] }; } },

  // Ten kinds of work, one per side, over the square.
  billboard: { cube: 236, faces: () => 10, cam: (t) => flat(13, mix(-20, 70, .6 * t + .4 * snap(t, 0, .4)), 660, -240, -190),
    screens: (t, n) => { const fill = (col, a) => Array(n.R).fill(bg(col, ' '.repeat(n.C))).map((r, i) => a[i] ?? r); const p = (s, col, b) => { const cv = canvas(n.C, n.R * 2); cv.rect(0, 0, n.C, n.R * 2, b); const k = width(s, 2) <= n.C ? 2 : 1; word(cv, s, Math.floor((n.C - width(s, k)) / 2), Math.floor((n.R * 2 - 7 * k) / 2), k, col); return cv.lines(); };
      return { ...jobs(n, t), [FORE]: p('YES', '#10233f', '#6cb6ff'), [6]: watch(n, t), [STAR]: p('SHIP', '#3a2500', '#ffc23d'), [7]: diff(n), [AFT]: p('NO', '#ffffff', '#c22f3a'), [8]: tests(n, t), [PORT]: p('FIX', '#06311f', '#3ddc97'), [9]: p('ON', '#ffe9ff', '#7a4bb0') }; } },

  // From below: the long job closes a ring round the dome's own centre.
  dome: { cube: 330, opacity: .5, cam: (t) => flat(82, mix(4, 26, t), 660, -70, -130),
    screens: (t, n) => { const w = n.C, h = n.R * 2, cv = canvas(w, h), k = Math.min(1, (Math.floor(t / PULSE) + out((t % PULSE) / .16)) / 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const dx = x - (w - 1) / 2, dy = y - (h - 1) / 2, r = Math.hypot(dx, dy), a = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1, o = Math.min(w, h) / 2; if (r < o - .5 && r > o - 6.5) cv.set(x, y, a < k ? (k >= 1 ? '#a8ffd8' : V) : '#3a3350'); }
      return { [KEEL]: cv.lines() }; } },

  // Nobody is looking. It is still working.
  railyard: { cube: 214, cam: (t) => flat(-9, mix(20, 16, t), 520, 330, 130),
    screens: (t, n) => ({ [FORE]: ['', '', ` ${c(B, 'Did they leave?')}`, '', t > PULSE * 2 ? ` ${c(Y, 'Keep working.')}` : ''], [PORT]: blank(), [CROWN]: blank() }) },

  // Through the front face and into the room.
  inside: { cube: 330, inside: true, opacity: .42, cam: (t) => flat(0, mix(-7, 5, t), mix(560, 2050, slide(t, .04, PULSE * 2 + .04)), 0, 0),
    screens: (t, n) => ({ ...jobs(n, t), [FORE]: ['', ` ${you('let me in')}`], [AFT]: watch(n, t), [STAR]: diff(n), [PORT]: tests(n, t) }) },

  crowd: { cube: 470, cam: (t) => { const k = Math.min(3, Math.floor(t / PULSE + .02)); return flat(-6, -90 * (k ? k - 1 + snap(t, k * PULSE, .15) : 0), 790, 0, 0); },
    screens: (t, n) => { const two = (a, b, col) => { const cv = canvas(n.C, n.R * 2); word(cv, a, Math.floor((n.C - width(a, 2)) / 2), 2 * Math.floor(n.R / 2 - 8), 2, col); word(cv, b, Math.floor((n.C - width(b, 2)) / 2), 2 * Math.floor(n.R / 2 + 1), 2, col); return cv.lines(); };
      return { [FORE]: two('EVERY', 'THING', W), [STAR]: poster(n, 'HAS', 3, Y, 4), [AFT]: poster(n, 'A', 6, C), [PORT]: poster(n, 'PLACE', 2, G), [CROWN]: tests(n, t), [KEEL]: long(n, t) }; } },

  // You look up at the tests again, on your own this time.
  pavement: { cube: 236, cam: (t) => flat(-84, mix(-10, 4, out(t / .7)), 800, 0, 0),
    screens: (t, n) => { const cv = canvas(n.C, (n.R - 3) * 2), pts = [], k = clamp(t / (PULSE * 1.3)); for (let i = 0; i <= 20; i++) pts.push(i < 7 ? [6 + i * .9, 9 + i * .9] : [11.4 + (i - 6) * .9, 14.4 - (i - 6) * .95]); pts.slice(0, Math.ceil(k * pts.length)).forEach(([x, y]) => cv.rect(x, y - 1, 3, 3, G));
      return { ...jobs(n, t), [CROWN]: [...cv.lines(), '', t > PULSE * 2 ? center(n, says(bold('Told you.')), 9) : ''] }; } },

  // The mark: edges, then the work, then the faces close over the skyline on the last swell.
  logo: { cube: 280, cam: (t) => flat(mix(-20, -22, out(t / 11)), mix(-8, 26, out(t / 11)), 470, 2, -100),
    style: (t) => ({ edge: .9 - .6 * ease((t - 4.9) / 1.2), face: ease((t - 4.9) / 1.2), text: ease((t - 2.7) / 1.1), title: ease((t - 5.7) / .75) }),
    screens: (t, n) => ({ ...jobs(n, t), [FORE]: ['', ` ${you('where is everything?')}`, '', `  ${says('Where you left it.')}`, '', ` ${you('')}${Math.floor(t * 2) % 2 ? ' ' : CUR}`] }) },
};

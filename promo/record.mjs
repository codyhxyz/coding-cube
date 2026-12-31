// Records six real terminal sessions into session.json: four Claude agents, a test board and a live diff.
// It spends real tokens. The demo repo is copied to ~/tinymark first, so a short path shows on screen; delete it after.
import pty from 'node-pty'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const D = process.env.HOME + '/tinymark', T = Number(process.argv[2] || 50) * 1000;
if (fs.existsSync(D)) throw new Error(`${D} already exists`);
fs.cpSync(import.meta.dirname + '/tinymark', D, { recursive: true });
for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=demo', '-c', 'user.email=demo@example.com', 'commit', '-qm', 'Stub every block, test every block']]) execFileSync('git', a, { cwd: D });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|HERDR|TMUX)/.test(k)));
Object.assign(env, { TERM: 'xterm-256color', COLORTERM: 'truecolor', PS1: '$ ' });
const cl = ['--model', 'haiku', '--permission-mode', 'acceptEdits', '--no-chrome', '--setting-sources', 'project', '--strict-mcp-config', '--settings', '{"claudeMdExcludes":["**/CLAUDE.md"]}', '--tools', 'Read,Edit,Write,Bash', '--allowedTools', 'Bash(node --test:*)'];
const ask = (f) => `Implement src/${f}.js and add four edge-case tests. Use Read to open files. The only shell command you need: node --test test/${f}.test.js`;
const faces = [
  ['claude', cl, ask('tables')], ['claude', cl, ask('lists')], ['claude', cl, ask('inline')], ['claude', cl, ask('code')],
  ['/bin/sh', ['-c', 'while :; do o=$(node --test --test-reporter=./board.mjs 2>&1); printf "\\033[H\\033[2J\\n%s\\n" "$o"; sleep 1; done']],
  ['/bin/sh', ['-c', 'while :; do o=$(git -c color.ui=always diff --stat; echo; git -c color.ui=always diff -U0 -- src | tail -22 | cut -c1-90); printf "\\033[H\\033[2J\\n%s\\n" "$o"; sleep 1; done']],
];
const t0 = Date.now(); const out = faces.map(() => []); const procs = [];
faces.forEach(([cmd, args, prompt], i) => {
  const p = pty.spawn(cmd, args, { name: 'xterm-256color', cols: 75, rows: 34, cwd: D, env }); procs.push(p);
  let buf = '', trusted = false, typed = false;
  p.onData((d) => {
    out[i].push([Date.now() - t0, d]); buf += d;
    const plain = buf.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s/g, '');
    if (prompt && !trusted && /trustthisfolder|Itrust/i.test(plain)) { trusted = true; buf = ''; setTimeout(() => p.write('\x1b[B'), 500); setTimeout(() => p.write('\r'), 900); }
    else if (prompt && !typed && /accepteditson|shift\+tab/i.test(plain)) {
      typed = true; const start = 900 + i * 350;
      [...prompt].forEach((c, k) => setTimeout(() => p.write(c), start + k * 24));
      setTimeout(() => p.write('\r'), start + prompt.length * 24 + 400);
    }
  });
});
setTimeout(() => { fs.writeFileSync(import.meta.dirname + '/session.json', JSON.stringify(out)); procs.forEach((p) => p.kill()); console.log(out.map((o) => [o.length, o.at(-1)?.[0]])); process.exit(); }, T);

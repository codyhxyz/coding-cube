import { Bash, InMemoryFs } from 'just-bash/browser';
import { packTar } from 'modern-tar';

// The portable shell has no network or JavaScript execution capability. Work
// stays in a worker so even an expensive shell script cannot freeze the cube.
const fs = new InMemoryFs({
  '/home/cube/README.md': `# Browser shell

Try ls, cat README.md, echo hello > note.txt, or echo hello | tr a-z A-Z.
Files are shared across all faces and last for this tab.
Use Download files to keep a copy.

This Bash-compatible shell runs file commands, pipes, and shell scripts.
Node.js, npm, Python, and native programs are not available in this mode.
For Node.js and npm, open Coding Cube in Chrome or Edge with site storage allowed.
`,
}, { maxTotalBytes: 64 * 1024 * 1024 });
fs.mkdirSync('/tmp', { recursive: true });
const sessions = new Map();

self.onmessage = ({ data: { id, face, input, download, cancel } }) => {
  if (cancel) { sessions.get(face)?.controller?.abort(); return; }
  let session = sessions.get(face);
  if (!session) {
    session = {
      bash: new Bash({ fs, cwd: '/home/cube', executionLimits: { maxLoopIterations: 10_000, maxCommandCount: 10_000, maxOutputSize: 1024 * 1024 } }),
      env: { HOME: '/home/cube', PWD: '/home/cube' },
      queue: Promise.resolve(),
    };
    sessions.set(face, session);
  }
  session.queue = session.queue.then(async () => {
    if (download) {
      const entries = [];
      for (const filename of fs.getAllPaths().filter((name) => name.startsWith('/home/cube/'))) {
        const stat = await fs.lstat(filename);
        const name = filename.slice('/home/cube/'.length);
        if (stat.isDirectory) entries.push({ header: { name, type: 'directory' } });
        else if (stat.isSymbolicLink) entries.push({ header: { name, type: 'symlink', linkname: await fs.readlink(filename) } });
        else {
          const body = await fs.readFileBuffer(filename);
          entries.push({ header: { name, type: 'file', size: body.length }, body });
        }
      }
      self.postMessage({ id, bytes: await packTar(entries) });
      return;
    }
    session.controller = new AbortController();
    const result = await session.bash.exec(input, { cwd: session.env.PWD, env: session.env, replaceEnv: true, signal: session.controller.signal });
    // ponytail: just-bash exec is per-command; retain cwd/env here. Functions and
    // aliases stay inside scripts until the library exposes persistent sessions.
    session.env = result.env;
    self.postMessage({ id, ...result });
  }).catch((error) => self.postMessage({ id, error: error.message }));
};
self.postMessage({ ready: true });

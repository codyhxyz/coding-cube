import { createLocalShell } from './local-shell.js';

// One Node runtime, one filesystem, independent shell processes for every face.
// The SDK downloads its runtime from StackBlitz; execution happens in this tab.
export const sandboxStatus = { phase: 'idle', storage: 'saving', preview: '' };
let runtime;
let database;
let saveTimer;
let saving = false;
let dirty = false;
let filesystemReady = false;
let shellWorker;
let shellReady;
let nextRequest = 0;
const shellRequests = new Map();
const sessions = new Map();
const queuedInput = new Map();
const readyFaces = new Set();
const failedFaces = new Set();
const excluded = /(^|\/)(node_modules|\.npm|\.cache)(\/|$)/;
const exportOptions = { format: 'binary', excludes: ['**/node_modules/**', '**/.npm/**', '**/.cache/**'] };
const initialFiles = {
  'README.md': { file: { contents: `# Your browser workspace

Each face has its own shell. All faces share these files.

Try:
  node hello.js
  echo "hello from another face" > note.txt
  cat note.txt
  npm install lodash
  node -e "console.log(require('lodash').camelCase('coding cube'))"

This is Node.js in your browser, not your computer's shell.
Native binaries, Python, and desktop apps are not installed here.
Source files are saved in this browser when storage is available.
After a reload, run npm install to restore dependencies.
Clearing site data removes saved files. Download a copy to keep your work.
` } },
  'hello.js': { file: { contents: `console.log('Hello from Coding Cube!');\nconsole.log('Running Node.js', process.version, 'in your browser.');\n` } },
  'package.json': { file: { contents: '{ "name": "cube-workspace", "private": true, "scripts": { "start": "node hello.js" } }\n' } },
};

function portableShell() {
  if (shellReady) return shellReady;
  shellReady = deadline(new Promise((resolve, reject) => {
    shellWorker = new Worker(new URL('/vendor/browser-shell.mjs', import.meta.url), { type: 'module' });
    shellWorker.onmessage = ({ data }) => {
      if (data.ready) { resolve(); return; }
      const request = shellRequests.get(data.id);
      shellRequests.delete(data.id);
      if (data.error) request?.reject(new Error(data.error));
      else request?.resolve(data);
    };
    shellWorker.onerror = (event) => {
      console.warn('Portable browser shell unavailable.', event.message);
      const error = new Error('Browser shell unavailable');
      reject(error);
      for (const request of shellRequests.values()) request.reject(error);
      shellRequests.clear();
    };
  }));
  return shellReady;
}

async function shellRequest(message) {
  await portableShell();
  return new Promise((resolve, reject) => {
    const id = ++nextRequest;
    shellRequests.set(id, { resolve, reject });
    shellWorker.postMessage({ id, ...message });
  });
}

function report(values) {
  Object.assign(sandboxStatus, values);
  window.dispatchEvent(new Event('cube:sandbox'));
}

function deadline(promise, milliseconds = 30_000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Browser workspace took too long to start')), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
}

async function storedFiles() {
  // A second tab can use a copy, but must not overwrite the first tab's files.
  const ownsFiles = await new Promise((resolve) => {
    if (!navigator.locks) { resolve(false); return; }
    void navigator.locks.request('coding-cube.sandbox', { ifAvailable: true }, (lock) => {
      resolve(Boolean(lock));
      if (lock) return new Promise(() => {}); // Released by the browser when the tab closes.
    }).catch(() => resolve(false));
  });
  if (!ownsFiles) report({ storage: 'temporary' });
  database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('coding-cube.sandbox', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Browser storage is busy'));
  });
  return new Promise((resolve, reject) => {
    const request = database.transaction('workspace').objectStore('workspace').get('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function workspace() {
  if (runtime) return runtime;
  report({ phase: 'starting' });
  runtime = (async () => {
    if (!globalThis.crossOriginIsolated) throw new Error('Browser isolation is unavailable');
    const { WebContainer } = await deadline(import('/vendor/webcontainer/1.6.4/index.js'));
    const boot = WebContainer.boot({ coep: 'require-corp', workdirName: 'cube' });
    let container;
    try {
      container = await deadline(boot);
    } catch (error) {
      // A late boot must not leave a second, unusable runtime consuming memory.
      boot.then((late) => late.teardown(), () => {});
      throw error;
    }
    try {
      // A successful boot does not mean this browser can execute Node. In
      // particular, catch runtime incompatibilities before six shells print
      // upstream stack traces over the cube.
      const probe = await deadline(container.spawn('jsh', ['-c', `node -e 'console.log("cube-ready")'`]));
      try {
        let output = '';
        const [code] = await deadline(Promise.all([
          probe.exit,
          probe.output.pipeTo(new WritableStream({ write(data) { output += data; } })),
        ]));
        if (code !== 0 || !output.includes('cube-ready')) throw new Error('Node is unavailable in this browser');
      } finally {
        probe.kill();
      }
      let files;
      try {
        files = await deadline(storedFiles(), 3000);
      } catch {
        // Never overwrite a snapshot we could not read.
        report({ storage: 'temporary' });
      }
      await deadline(container.mount(files ?? initialFiles));
      // fs.watch is rooted at workdir already (unlike export). Passing /home/cube
      // silently watches the wrong path and would never save terminal edits.
      container.fs.watch('.', { recursive: true }, (_event, filename) => {
        const name = typeof filename === 'string' ? filename : new TextDecoder().decode(filename);
        if (excluded.test(name)) return;
        dirty = true;
        if (sandboxStatus.storage !== 'temporary') report({ storage: 'saving' });
        // A fixed window, not a debounce: continuous writes must still get saved.
        saveTimer ??= setTimeout(() => { saveTimer = null; void saveWorkspace(); }, 500);
      });
      container.on('server-ready', (_port, url) => {
        if (new URL(url).protocol === 'https:') report({ preview: url });
      });
      container.on('port', (_port, type, url) => {
        if (type === 'close' && sandboxStatus.preview === url) report({ preview: '' });
      });
      filesystemReady = true;
      report({ storage: sandboxStatus.storage === 'temporary' ? 'temporary' : 'saved' });
      return container;
    } catch (error) {
      container.teardown();
      throw error;
    }
  })().catch((error) => {
    report({ phase: 'preview' });
    console.warn('Browser workspace unavailable; keeping the cube interactive.', error);
    throw error;
  });
  return runtime;
}

export async function saveWorkspace() {
  if (!dirty || saving || !filesystemReady || sandboxStatus.storage === 'temporary') return;
  saving = true;
  dirty = false;
  try {
    const container = await runtime;
    const files = await container.export(container.workdir, exportOptions);
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('workspace', 'readwrite');
      transaction.objectStore('workspace').put(files, 'files');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    if (!dirty) report({ storage: 'saved' });
  } catch {
    dirty = true;
    report({ storage: 'temporary' });
  } finally {
    saving = false;
    if (dirty && sandboxStatus.storage !== 'temporary') void saveWorkspace();
  }
}

export async function downloadWorkspace({ portable = sandboxStatus.phase === 'shell' } = {}) {
  let bytes;
  if (portable) bytes = (await shellRequest({ face: 'download', download: true })).bytes;
  else {
    const container = await workspace();
    bytes = await container.export(container.workdir, { ...exportOptions, format: 'zip' });
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: portable ? 'application/x-tar' : 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = portable ? 'coding-cube.tar' : 'coding-cube.zip';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Keep processes alive when changing face count or attaching a computer. Rebuilding
// the cube must not kill a running job or change a shell's working directory.
async function sessionFor(facet, size) {
  if (!sessions.has(facet.face)) {
    const pending = (async () => {
      const container = await workspace();
      const spawning = container.spawn('jsh', { terminal: size, env: { 'CUBE_FACE': facet.name } });
      let process;
      try {
        process = await deadline(spawning);
      } catch (error) {
        spawning.then((late) => late.kill(), () => {});
        throw error;
      }
      readyFaces.add(facet.face);
      failedFaces.delete(facet.face);
      report({ phase: failedFaces.size ? 'partial' : 'ready' });
      const session = { process, writer: process.input.getWriter(), term: null, tail: '' };
      void process.output.pipeTo(new WritableStream({
        write(data) {
          // ponytail: bounded output replay, not a terminal snapshot; use xterm's
          // serialize addon if exact full-screen-app restoration becomes necessary.
          session.tail = (session.tail + data).slice(-64 * 1024);
          session.term?.write(data);
        },
      })).catch(() => {});
      void process.exit.then(() => {
        sessions.delete(facet.face);
        session.exited = true;
        session.term?.write('\r\nShell finished. Press Enter to open another.\r\n');
      }).catch(() => { sessions.delete(facet.face); session.exited = true; });
      return session;
    })();
    sessions.set(facet.face, pending);
    pending.catch(() => sessions.delete(facet.face));
  }
  return sessions.get(facet.face);
}

export function createBrowserShell({ term, facet, commands }) {
  let disposed = false;
  let session;
  let fallback;
  term.write('Starting browser shell…\r\n');

  const input = term.onData((data) => {
    if (fallback || disposed) return;
    if (session?.exited) {
      if (data.includes('\r')) { session = null; void connect(); }
    } else if (session) {
      void session.writer.write(data).catch(() => {});
    } else {
      queuedInput.set(facet.face, (queuedInput.get(facet.face) || '') + data);
    }
  });
  const resize = term.onResize((size) => session?.process.resize(size));

  async function connect() {
    try {
      const next = await sessionFor(facet, { cols: term.cols, rows: term.rows });
      if (disposed) return;
      session = next;
      session.term = term;
      session.process.resize({ cols: term.cols, rows: term.rows });
      term.write('\x1b[2J\x1b[H' + session.tail);
      const pending = queuedInput.get(facet.face);
      queuedInput.delete(facet.face);
      if (pending) await session.writer.write(pending);
    } catch {
      if (disposed) return;
      if (session?.term === term) session.term = null;
      session = null;
      input.dispose();
      resize.dispose();
      term.write('\x1b[2J\x1b[H');
      if (queuedInput.has(facet.face)) {
        term.write('Your queued input was not run. Type help to explore the cube preview.\r\n');
        queuedInput.delete(facet.face);
      }
      failedFaces.add(facet.face);
      readyFaces.delete(facet.face);
      report({ phase: readyFaces.size ? 'partial' : 'preview' });
      try {
        await portableShell();
        if (disposed) return;
        report({ phase: readyFaces.size ? 'partial' : 'shell' });
        fallback = createLocalShell({
          term, facet,
          commands: {
            ...commands,
            help(_args, { println }) {
              println('ls · cat · echo · grep · sed · awk · pipes · bash scripts');
              println('Files are shared across faces. Download files to keep a copy.');
              println('Node.js and npm need the full workspace in Chrome or Edge.');
            },
          },
          execute: (input) => shellRequest({ face: facet.face, input }),
          interrupt: () => shellWorker.postMessage({ face: facet.face, cancel: true }),
        });
      } catch {
        if (!disposed) fallback = createLocalShell({ term, facet, commands });
      }
    }
  }
  void connect();
  return {
    dispose() {
      disposed = true;
      input.dispose();
      resize.dispose();
      fallback?.dispose();
      if (session?.term === term) session.term = null;
    },
  };
}

window.addEventListener('beforeunload', (event) => {
  if (!dirty && !saving) return;
  event.preventDefault();
  event.returnValue = '';
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void saveWorkspace();
});

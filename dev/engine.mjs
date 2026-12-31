// The one-canvas engine on live terminals, for looking at and for measuring. Not part of the
// site: nothing under dev/ is built, deployed or copied into the runtime image.
//
//   node dev/engine.mjs                              then open the address it prints
//   PORT=8170 CODING_CUBE_SHELL=/path node dev/engine.mjs
//
// ?faces=6..10   ?card shows a sheet of awkward text on every face, with no shell
//
// It is the real gateway on a port of its own, plus one page.

import { readFile } from 'node:fs/promises';
import { createRuntime } from '../src/server/runtime.js';

const token = 'engine-dev';
const runtime = createRuntime({
  host: '127.0.0.1',
  port: Number(process.env.PORT || 8170),
  cwd: process.cwd(),
  shell: process.env.CODING_CUBE_SHELL || process.env.SHELL,
  herdr: null,
  webOrigin: 'http://127.0.0.1',
  token,
});
const [respond] = runtime.server.listeners('request');
runtime.server.removeAllListeners('request');
runtime.server.on('request', async (req, res) => {
  if (new URL(req.url, 'http://localhost').pathname !== '/') return respond(req, res);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(await readFile(new URL('engine.html', import.meta.url)));
});

const { port } = await runtime.start();
console.log(`listening at http://127.0.0.1:${port}/#token=${token}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => runtime.stop().then(() => process.exit()));

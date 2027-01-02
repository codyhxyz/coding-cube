import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pty from 'node-pty';
import WebSocket from 'ws';
import { SwipeGate } from '../public/app/air-swipe.js';
import { plainLabel } from '../public/app/herdr.js';
import { accessoryKeyInput, commandKeyInput, commandPromptDirection, ctrlCode, promptLine } from '../public/app/terminal-keys.js';
import { DEFAULT_AGENTCORE_ORIGIN, DEFAULT_WEB_ORIGIN, mixedContentBlocked, normalizeHostOrigin, pairingUrl, parseFragment } from '../public/app/connection-config.js';
import {
  encodeResize as encodeProtocolResize,
  encodeStdin as encodeProtocolStdin,
  parseStatusFrame as parseProtocolStatus,
  SHELL_CHANNEL,
} from '../public/app/agentcore-protocol.js';
import {
  clampFaceCount as canonicalClampFaceCount,
  DEFAULT_FACE_COUNT as CANONICAL_DEFAULT_FACE_COUNT,
  MAX_FACE_COUNT as CANONICAL_MAX_FACE_COUNT,
  MIN_FACE_COUNT as CANONICAL_MIN_FACE_COUNT,
} from '../public/app/face-count.js';
import { createLocalShell, splitKeys } from '../public/app/local-shell.js';
import { DEPTH, solid } from '../public/app/solid.js';
import { buildFacets, frontFace, MAX_FACES, neighbourFace, netArea, setFaceCount } from '../public/app/facets.js';
import {
  createWorkspaceLifecycle,
  deriveWorkspaceState,
  describeActivity,
  formatElapsed,
  sleepPolicy,
  STUCK_AFTER_MS,
  workingPanes,
} from '../public/app/workspace.js';
import qrcode from 'qrcode-generator';
import {
  DAMPING,
  DRAG_DAMPING,
  DRAG_STOP_SPEED,
  dragVelocity,
  integrateDamped,
  MAX_ANGULAR_SPEED,
  MAX_DRAG_ANGULAR_SPEED,
  MAX_SETTLE_SECONDS,
  momentumDuration,
  momentumSliderValue,
  SETTLE_SECONDS,
  SpaceController,
  STOP_SPEED,
} from '../public/app/space.js';
import { mintReply, prepareReply, sessionReply } from '../src/minter-contract.js';
import { VENDOR_ASSETS } from '../src/vendor-assets.js';
import { readCloudOptions, readServerOptions } from '../src/server/config.js';
import { createCloudRoutes } from '../src/server/cloud/routes.js';
import {
  clampFaceCount,
  countCubeFaces,
  cubeSetupPlan,
  DEFAULT_FACE_COUNT,
  ensureCubeWorkspace,
  MAX_FACE_COUNT,
  MIN_FACE_COUNT,
  selectCubeFaces,
  sessionPaneIds,
  listHerdrTabs,
  locateFace,
  locateTab,
  stillLocated,
  watchHerdrState,
} from '../src/server/herdr-state.js';
import { HERDR_WINDOW_ARGS, herdrWindowEnv, steerToPane, steerWindow, windowSize } from '../src/server/herdr-window.js';
import { arrange, place, startMode } from '../public/app/startup.js';
import { browserOriginAllowed } from '../src/server/origin.js';
import { createBusyTracker } from '../src/server/busy.js';
import { createRuntime } from '../src/server/runtime.js';
import { HISTORY_LIMIT, TerminalHistory } from '../src/server/terminal-history.js';
import { createTailnetIdentity, parseServeIdentity, parseServeStatus, parseStatus, parseWhois } from '../src/server/tailscale.js';
import { loadCloudToken, loadOrCreateToken, newToken, rotateToken, saveCloudToken } from '../src/server/token-store.js';
import { qrBlock, qrModules } from '../src/cli/terminal-qr.js';
import {
  encodeResize as encodeHarnessResize,
  encodeStdin as encodeHarnessStdin,
  parseStatusFrame as parseHarnessStatus,
} from '../src/shell-client.mjs';

await checkHerdrStateEndpoint();
await checkGatewayOnly();
await checkRenamedBrowserStore();
await checkAwsLoginFailStop();
await checkRuntimeProvisioningHelper();
await checkFaceCount();
await checkHostedMinter();
await checkStateMachineRegressions();

assert.equal(commandKeyInput({ key: 'ArrowLeft', metaKey: true }), '\x01', 'command-left should move to the start of the shell input');
assert.equal(commandKeyInput({ key: 'ArrowRight', metaKey: true }), '\x05', 'command-right should move to the end of the shell input');
assert.equal(commandKeyInput({ key: 'Backspace', metaKey: true }), '\x15', 'command-backspace should delete to the start of the shell input');
assert.equal(commandPromptDirection({ key: 'ArrowUp', metaKey: true }), -1, 'command-up should jump to the previous prompt');
assert.equal(commandPromptDirection({ key: 'ArrowDown', metaKey: true }), 1, 'command-down should jump to the next prompt');
assert.equal(promptLine([3, 11, 27], 20, -1), 11, 'previous prompt navigation should choose the nearest earlier prompt');
assert.equal(promptLine([3, 11, 27], 20, 1), 27, 'next prompt navigation should choose the nearest later prompt');
assert.equal(commandKeyInput({ key: 'a', metaKey: true }), undefined, 'xterm should retain its working command-A behavior');
assert.equal(commandKeyInput({ key: 'ArrowLeft', altKey: true }), undefined, 'xterm should retain its working option-arrow behavior');

assert.equal(accessoryKeyInput('escape'), '\x1b', 'the key row should send escape where phones have no key for it');
assert.equal(accessoryKeyInput('tab'), '\t', 'the key row should send tab');
assert.equal(accessoryKeyInput('up'), '\x1b[A', 'arrows should use normal cursor keys by default');
assert.equal(accessoryKeyInput('up', { applicationCursorKeys: true }), '\x1bOA', 'arrows should follow the application cursor mode');
assert.equal(ctrlCode('c'), '\x03', 'sticky ctrl should interrupt');
assert.equal(ctrlCode('C'), '\x03', 'sticky ctrl should ignore the shift state of a soft keyboard');
assert.equal(ctrlCode('1'), undefined, 'sticky ctrl should pass through characters with no control code');

assert.equal(browserOriginAllowed('https://cube.example', 'https://cube.example'), true, 'the configured hosted UI should reach the host');
assert.equal(browserOriginAllowed('https://evil.example', 'https://cube.example'), false, 'other hosted origins must not reach local shells');
assert.equal(
  browserOriginAllowed('https://mymac.tail47c266.ts.net', { webOrigin: 'https://cube.example', exposure: { tsOrigin: 'https://mymac.tail47c266.ts.net' } }),
  true,
  'an exposed tailnet address should reach its own host',
);
assert.equal(
  browserOriginAllowed('https://mymac.tail47c266.ts.net', { webOrigin: 'https://cube.example', exposure: { tsOrigin: null } }),
  false,
  'a tailnet origin should not be trusted before exposure is detected',
);
assert.equal(
  browserOriginAllowed('http://mymac.local:8064', { webOrigin: 'https://cube.example', requestHost: 'mymac.local:8064', remote: true }),
  true,
  'a phone browsing the host directly should be same-origin',
);
assert.equal(
  browserOriginAllowed('http://evil.example', { webOrigin: 'https://cube.example', requestHost: 'evil.example', remote: false }),
  false,
  'a site that rebinds its DNS to loopback must not be trusted by its own Host header',
);

const tokenDir = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-token-'));
const tokenEnv = { CODING_CUBE_STATE_DIR: tokenDir };
assert.equal(readServerOptions(tokenEnv, []).herdr, null, 'a clean install should start ordinary shells without Herdr setup');
assert.equal(readServerOptions({ ...tokenEnv, CODING_CUBE_HERDR: 'herdr' }, []).herdr, 'herdr', 'Herdr attachment should remain an explicit option');
assert.equal(readServerOptions(tokenEnv, []).expose, false, 'exposing the cube to a tailnet should stay opt-in');
assert.equal(readServerOptions({ ...tokenEnv, CODING_CUBE_GATEWAY_ONLY: '1' }, []).gatewayOnly, true, 'the cloud host should expose terminals without serving a second cube');
assert.equal(readServerOptions(tokenEnv, ['--expose']).expose, true, '--expose should opt in to tailnet exposure');
assert.equal(readServerOptions({ ...tokenEnv, CODING_CUBE_TAILSCALE: 'serve' }, []).serveOnly, true, 'a cloud gateway should use Tailscale Serve without binding to the tailnet IP');
const parsedCloud = readCloudOptions({}, [
  '--runtime-arn=arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/test',
  '--region', 'us-west-2', '--origin=https://first.example', '--origin', 'https://second.example', '--pin-session',
]);
assert.equal(parsedCloud.region, 'us-west-2', 'cloud options should accept both inline and spaced values');
assert.deepEqual(parsedCloud.origins, ['https://first.example'], 'repeated --origin remains first-value-wins');
assert.equal(parsedCloud.pinSession, true, 'a bare boolean flag should remain accepted');
assert.equal(readCloudOptions({}, ['--runtime-arn']), null, 'a bare value option must not become a truthy runtime ARN');
assert.doesNotThrow(() => readServerOptions(tokenEnv, ['--unknown-option']), 'unknown server options were historically ignored');
assert.deepEqual(
  readServerOptions({ ...tokenEnv, CODING_CUBE_TAILSCALE_USERS: 'me@example.com, other@example.com ' }, []).tailscaleUsers,
  ['me@example.com', 'other@example.com'],
  'the optional Tailscale identity allowlist should be configuration, not another login flow',
);
const firstToken = loadOrCreateToken(tokenEnv);
assert.equal(loadOrCreateToken(tokenEnv), firstToken, 'pairing should survive a restart so phones stay paired');
assert.equal((await stat(path.join(tokenDir, 'token'))).mode & 0o777, 0o600, 'the pairing code should not be world readable');
assert.notEqual(rotateToken(tokenEnv), firstToken, 'rotating should invalidate the old pairing code');
assert.equal(readServerOptions({ ...tokenEnv, CODING_CUBE_TOKEN: 'from-env' }, []).token, 'from-env', 'an explicit token should win over the stored one');

// The cloud's pairing code is a Cloudflare secret that cannot be read back, so unlike the
// local token this one is never invented on demand: a machine that made one up would print a
// QR that pairs a phone to a 401.
assert.equal(loadCloudToken(tokenEnv), '', 'a machine that has never held the cloud code must not conjure one');
const cloudCode = newToken();
saveCloudToken(cloudCode, tokenEnv);
assert.equal(loadCloudToken(tokenEnv), cloudCode, 'the cloud code should survive a restart so the QR can be reprinted');
assert.equal((await stat(path.join(tokenDir, 'cloud-token'))).mode & 0o777, 0o600, 'the cloud pairing code should not be world readable');
assert.equal(loadCloudToken({ ...tokenEnv, CUBE_PAIRING_TOKEN: 'from-the-environment' }), 'from-the-environment', 'an explicit cloud code should win over the stored one');
assert.throws(() => saveCloudToken('short', tokenEnv), 'something too short to be a pairing code must not overwrite a working one');
assert.equal(loadCloudToken(tokenEnv), cloudCode, 'a rejected write must leave the code that still works in place');
await rm(tokenDir, { recursive: true, force: true });

// The cloud is served from the hosted origin itself, as Pages Functions, so from the hosted
// page it is same-origin. That is the whole property: an https page cannot fetch loopback at
// all, so any cloud address on 127.0.0.1 makes the website a decoration and the real cube
// something you have to start a process to reach.
assert.equal(DEFAULT_AGENTCORE_ORIGIN, DEFAULT_WEB_ORIGIN, 'the hosted cube must reach its cloud on its own origin, never through a process on somebody’s machine');
assert.doesNotMatch(await readFile('public/app/connection.js', 'utf8'), /tail47c266/, 'the always-on box AgentCore replaced must not come back as a second cloud');
// `npm start` with CUBE_RUNTIME_ARN serves the Cube and the minter on one origin, so a
// page it served must ask itself. Measured: without this the page on :8064 fetched
// :8787 and Chrome refused it for CORS, silently against whichever runtime was there.
const mainSource = await readFile('public/app/main.js', 'utf8');
assert.match(
  mainSource,
  /resolveCloudBase[\s\S]{0,1600}location\.origin/,
  'a Cube served by the minter must mint from its own origin, not another port',
);
// The other half, and the one MULTI_USER.md warns about: the probe must not outvote an
// operator who pointed the cloud at a specific API. Only the built-in default gets
// superseded by a minter answering here, or deploying the multi-user mint endpoint would
// silently keep using whatever serves the page.
assert.match(
  mainSource,
  /fallback !== DEFAULT_AGENTCORE_ORIGIN/,
  'an explicitly configured cloud origin must win over the same-origin probe',
);
// …and the constant it names has to actually be in scope. The assertion above passed for a
// week while DEFAULT_AGENTCORE_ORIGIN was used but never imported: the string was there,
// the binding was not, so every cloud connect died on a ReferenceError and painted
// "Cloud unavailable: DEFAULT_AGENTCORE_ORIGIN is not defined" over the cube. A browser
// module cannot be imported here to catch that, so read the bindings instead.
for (const name of (await readdir('public/app')).filter((file) => file.endsWith('.js'))) {
  const source = stripLiterals(await readFile(`public/app/${name}`, 'utf8'));
  const bound = new Set(['JSON']);
  for (const clause of source.matchAll(/import\s+(?:([\w$]+)\s*,\s*)?(?:\{([^}]*)\})?[^;]*?from/g)) {
    if (clause[1]) bound.add(clause[1]);
    for (const specifier of (clause[2] || '').split(',')) {
      const local = specifier.trim().split(/\s+as\s+/).pop()?.trim();
      if (local) bound.add(local);
    }
  }
  for (const declared of source.matchAll(/(?:export\s+)?(?:const|let|var|function|class)\s+([\w$]+)/g)) bound.add(declared[1]);
  // `export { X as Y } from …` never binds Y locally, but naming it is not a reference either.
  for (const clause of source.matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
    for (const specifier of clause[1].split(',')) {
      for (const part of specifier.split(/\s+as\s+/)) bound.add(part.trim());
    }
  }
  // Not after a dot: HTMLMediaElement.HAVE_CURRENT_DATA is the platform's constant, not ours.
  for (const [used] of source.matchAll(/(?<![.\w$])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) {
    assert.ok(bound.has(used), `public/app/${name} uses ${used} without importing or declaring it`);
  }
}

// Comments and string literals are full of SCREAMING_SNAKE that is prose or a wire value —
// 'AWS_LOGIN_REQUIRED' is a code the server sends, not an identifier this file needs.
//
// One pass, one alternation, deliberately: stripping quotes in separate passes lets an
// apostrophe inside a double-quoted string ("Couldn't read the clipboard") open a phantom
// string, and from there every pairing is off by one — the code is eaten and the literals
// survive, which is precisely backwards. Left to right, whichever delimiter opens first wins.
function stripLiterals(source) {
  return source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g,
    ' ',
  );
}
// Pinning the session server-side is only safe if the client adopts the id the 409 carries;
// without this every call 409s forever and cloud mode is simply broken.
assert.match(
  mainSource,
  /status === 409[\s\S]{0,200}adoptSessionId/,
  'a 409 from a pinned minter must be adopted, not just reported',
);
// faces[].paneId is the join key the browser uses against busy.panes; a minter that
// drops one half leaves "Agent working — sleep paused" permanently unreachable. Asserted
// through the shared builder, so it holds for the hosted minter as well as the loopback one.
{
  const forwarded = prepareReply({
    sessionId: 'cube-test-12345678-1234-1234-1234-123456789012',
    json: { state: 'ready', faces: [{ face: 0, paneId: 'pane-a' }], busy: { panes: ['pane-a'] }, persistence: { efs: true } },
    request: clampFaceCount(6),
    elapsedMs: 12,
  });
  assert.deepEqual(forwarded.busy, { panes: ['pane-a'] }, '/prepare must forward the container busy block or the Working state can never fire');
  assert.equal(forwarded.faces[0].paneId, 'pane-a', 'the join key the browser matches busy.panes against must survive the trip');
  assert.deepEqual(forwarded.persistence, { efs: true }, '/prepare must forward what the container says about persistence');
  assert.equal(forwarded.invokedInMs, 12, 'the browser is told how long the mount actually took');
  const absent = prepareReply({ sessionId: 's', json: null, request: clampFaceCount(undefined), elapsedMs: 0 });
  assert.equal(absent.busy, null, 'a container that says nothing about busy panes is unknown, never falsely idle');
  assert.equal(absent.state, 'unknown', 'an unparseable body is an unknown state rather than a claimed ready one');
  assert.deepEqual(absent.faces, [], 'no faces served is an empty list, not undefined the browser has to guard');
}
assert.equal(normalizeHostOrigin('mymac.tailnet.ts.net'), 'https://mymac.tailnet.ts.net', 'a bare address needs TLS to be reachable from the hosted page');
assert.equal(normalizeHostOrigin('127.0.0.1:8064'), 'http://127.0.0.1:8064', 'loopback stays plain http');
assert.equal(normalizeHostOrigin('https://mymac.ts.net/'), 'https://mymac.ts.net', 'a pasted URL should reduce to its origin');
assert.equal(normalizeHostOrigin('not a host'), null, 'unparseable input should be rejected rather than guessed at');
assert.deepEqual(parseFragment('#token=abc'), { host: null, token: 'abc' }, 'the original pairing link should keep working');
assert.deepEqual(
  parseFragment(`#host=${encodeURIComponent('https://mymac.ts.net')}&token=abc`),
  { host: 'https://mymac.ts.net', token: 'abc' },
  'one link should carry both the address and the pairing code',
);
assert.equal(mixedContentBlocked('https:', 'http://mymac.ts.net:8064'), true, 'an https page cannot reach a plain remote host');
assert.equal(mixedContentBlocked('https:', 'http://127.0.0.1:8064'), false, 'browsers exempt loopback from mixed content');
assert.equal(mixedContentBlocked('http:', 'http://mymac.ts.net:8064'), false, 'a plain page can reach a plain host');
assert.match(pairingUrl('https://cube.example', 'https://mymac.ts.net', 'abc'), /#host=https%3A%2F%2Fmymac\.ts\.net&token=abc$/, 'the printed pairing link should configure a phone in one step');

// A workspace waking from sleep and a workspace that is broken produce the same picture
// — six terminals retrying — unless something says which one is happening.
assert.equal(deriveWorkspaceState({ connection: 'unpaired' }).state, null, 'a computer you own has no sleep cycle to report');
const asleep = deriveWorkspaceState({ cloud: true, connection: 'unpaired' });
assert.equal(asleep.state, 'sleeping', 'a cloud workspace that has never started is asleep, not broken');
assert.equal(asleep.action, 'Wake', 'every lifecycle state must name a way out');

const waking = deriveWorkspaceState({ cloud: true, preparing: true, workspace: { state: 'booting', phase: 'restore' } });
assert.equal(waking.state, 'waking');
assert.equal(waking.detail, 'Restoring files…', 'a wake should say which step is running rather than spin');
assert.equal(waking.action, 'Cancel', 'a wake nobody can see the end of has to be refusable');
assert.equal(
  deriveWorkspaceState({ cloud: true, connection: 'connected', faces: 4, workspace: { state: 'ready' } }).detail,
  'Opening terminals…',
  'four of six faces attached is still waking, and saying Ready then would be a lie',
);
assert.equal(
  deriveWorkspaceState({ cloud: true, connection: 'connected', faces: 6, faceCount: 10, workspace: { state: 'ready' } }).state,
  'waking',
  'six open sockets must not make a configured ten-face workspace Ready',
);
const tenAttached = deriveWorkspaceState({ cloud: true, connection: 'connected', faces: 10, faceCount: 10, workspace: { state: 'ready' } });
assert.equal(tenAttached.state, 'ready', 'a ten-face workspace becomes Ready only at 10/10');
assert.equal(tenAttached.detail, 'All 10 terminals are attached.', 'Ready copy must follow the served count rather than hard-code six');
assert.equal(
  deriveWorkspaceState({ cloud: true, preparing: true, elapsedMs: STUCK_AFTER_MS }).state,
  'attention',
  'a wake that never lands must stop calling itself Waking; cold start was measured at 1.3s',
);
assert.equal(deriveWorkspaceState({ cloud: true, workspace: { state: 'saving' } }).detail, 'Saving your workspace before sleep');
assert.equal(
  deriveWorkspaceState({ cloud: true, error: { message: 'AWS login required' } }).action,
  'Reconnect',
  'expired credentials need the provider named, not a retry loop',
);

const cubeFaces = [{ face: 0, label: 'Face 1', paneId: 'pane-a' }, { face: 1, label: 'Face 2', paneId: 'pane-b' }];
const attached = { cloud: true, connection: 'connected', faces: 6, workspace: { state: 'ready', faces: cubeFaces } };
assert.equal(deriveWorkspaceState(attached).state, 'ready');
assert.equal(
  deriveWorkspaceState({ ...attached, preparing: true }).state,
  'ready',
  'the detail refresh is an /invocations call on a live workspace; painting it as a wake made an open popover flap every 15s',
);
assert.equal(deriveWorkspaceState(attached).note, null, 'nothing may claim an agent is working without a pane saying so');
const busyCube = deriveWorkspaceState({
  ...attached,
  busy: { busy: true, reason: 'pane', panes: { 'pane-a': { status: 'working', busy: true }, 'pane-b': { status: 'blocked' } } },
});
assert.equal(busyCube.state, 'working');
assert.equal(busyCube.note, 'Agent working — sleep paused', 'the sleep guarantee is the promise users most need to trust');
assert.match(busyCube.detail, /Face 1/, 'a working agent should be named by the face it is in');
// agent_status is idle, working, blocked, done, unknown. `blocked` is an agent waiting on
// a human, which is exactly when sleeping the microVM is correct.
assert.equal(
  workingPanes({ panes: { a: { status: 'blocked' }, b: { status: 'unknown' }, c: { status: 'idle' }, d: { status: 'done' } } }).length,
  0,
  'only `working` may pause sleep, or a cube with an idle agent never sleeps at all',
);

assert.equal(formatElapsed(4999), '0:04');
assert.equal(formatElapsed(65_000), '1:05', 'elapsed time should read as a clock, not milliseconds');
const activityNow = Date.parse('2026-08-04T12:00:00Z');
assert.equal(describeActivity({ cloud: true, connection: 'connected' }), 'active now');
assert.equal(describeActivity({ cloud: false, connection: 'idle', lastConnected: activityNow - 5_000, now: activityNow }), 'just now');
assert.equal(describeActivity({ cloud: false, connection: 'idle', lastConnected: activityNow - 120_000, now: activityNow }), '2m ago');
assert.equal(describeActivity({ cloud: true, connection: 'unpaired' }), 'never started');
assert.equal(describeActivity({ cloud: true, connection: 'unpaired', lastConnected: activityNow - 7_200_000, now: activityNow }), 'slept 2h ago');
assert.equal(
  describeActivity({ cloud: true, connection: 'unpaired', lastConnected: activityNow - 5_000, now: activityNow }),
  'slept just now',
  'a workspace that has only just stopped should not report "slept just now ago"',
);
assert.equal(sleepPolicy(600), 'Sleeps after 10 minutes with no terminal or agent activity.');
assert.match(sleepPolicy(), /^Sleeps on its own/, 'an unknown idle timeout must not be reported as a number we cannot read');

// The elapsed clock, on an injected one so the assertion is about behaviour and not timing.
let lifecycleClock = 0;
const lifecycleTicks = [];
const lifecycleSeen = [];
const lifecycleProbe = createWorkspaceLifecycle({
  onChange: (snapshot, meta) => lifecycleSeen.push({ ...snapshot, ...meta }),
  now: () => lifecycleClock,
  schedule: (fn) => lifecycleTicks.push(fn),
  cancel: () => {},
});
lifecycleProbe.update({ cloud: true, preparing: true });
assert.equal(lifecycleSeen.at(-1).stateChanged, true, 'entering a state is what a screen reader should hear');
assert.equal(lifecycleProbe.snapshot().elapsed, null, 'a two-second cold start needs no stopwatch');
lifecycleClock += 5000;
lifecycleTicks.at(-1)();
assert.equal(lifecycleSeen.at(-1).elapsed, '0:05', 'past five seconds the wait must show how long it has been');
assert.equal(lifecycleSeen.at(-1).stateChanged, false, 'the ticking clock must not re-announce itself over terminal input');
lifecycleProbe.dispose();

// The clock is an input, not decoration: a wake nothing ever finishes has to escalate on
// its own, and must not reset that clock and flip straight back to Waking.
let stuckClock = 0;
const stuckTicks = [];
const stuckProbe = createWorkspaceLifecycle({ now: () => stuckClock, schedule: (fn) => stuckTicks.push(fn), cancel: () => {} });
stuckProbe.update({ cloud: true, preparing: true });
assert.equal(stuckProbe.snapshot().state, 'waking');
stuckClock += STUCK_AFTER_MS;
stuckTicks.at(-1)();
assert.equal(stuckProbe.snapshot().state, 'attention', 'a wake with no end in sight must stop calling itself Waking');
assert.equal(stuckProbe.snapshot().elapsed, '1:30', 'the escalated state keeps the clock the wait earned');
stuckClock += 2000;
stuckTicks.at(-1)();
assert.equal(stuckProbe.snapshot().state, 'attention', 'escalation must be stable, not a flip-flop once a tick resets it');
stuckProbe.update({ preparing: false, connection: 'connected', faces: 6, workspace: { state: 'ready' } });
assert.equal(stuckProbe.snapshot().state, 'ready', 'a wake that finally lands clears the escalation and the clock');
assert.equal(stuckProbe.snapshot().elapsed, null);
stuckProbe.dispose();

// Refreshing costs an /invocations call, and an /invocations call resets the very idle
// timer it reports on. It happens when the user asks for details, and not otherwise.
let lifecycleRefreshes = 0;
const gatedProbe = createWorkspaceLifecycle({ refresh: () => { lifecycleRefreshes += 1; }, schedule: () => 1, cancel: () => {} });
gatedProbe.setDetailInterest(true);
assert.equal(lifecycleRefreshes, 1, 'opening workspace details should ask once, immediately');
gatedProbe.setDetailInterest(true);
assert.equal(lifecycleRefreshes, 1, 'an already-open panel must not stack refresh loops on itself');
gatedProbe.setDetailInterest(false);
assert.equal(lifecycleRefreshes, 1, 'a closed panel must stop asking, or no workspace ever sleeps');
gatedProbe.dispose();

assert.deepEqual(
  parseStatus({
    BackendState: 'Running',
    Self: { DNSName: 'mymac.tail47c266.ts.net.', TailscaleIPs: ['100.117.81.83', 'fd7a:115c:a1e0::f801:51aa'] },
    CertDomains: null,
    CurrentTailnet: { MagicDNSEnabled: true },
  }),
  { running: true, dnsName: 'mymac.tail47c266.ts.net', ip: '100.117.81.83', certDomains: [], magicDns: true },
  'the trailing dot in a MagicDNS name should not reach the browser',
);
// Binding to the tailnet address is the no-certificate path to shells on a phone.
assert.equal(
  parseStatus({ BackendState: 'Running', Self: { DNSName: 'm.ts.net.', TailscaleIPs: ['fd7a:115c::1', '100.64.0.2'] } }).ip,
  '100.64.0.2',
  'the IPv4 tailnet address is the one to bind',
);
assert.deepEqual(parseServeStatus({}, 8064), { tsOrigin: null, funnel: false }, 'an idle tailscale serve reports nothing to expose');
assert.deepEqual(
  parseServeStatus({
    Web: { 'mymac.tail47c266.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8064' } } } },
    AllowFunnel: { 'mymac.tail47c266.ts.net:443': true },
  }, 8064),
  { tsOrigin: 'https://mymac.tail47c266.ts.net', funnel: true },
  'an active serve rule should be recognised, funnel included',
);
assert.deepEqual(parseServeStatus({ Web: { 'mymac.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } }, 8064).tsOrigin, null, 'a serve rule for another port is not our exposure');
// Identity comes from `tailscale whois`, so a device Tailscale vouches for needs
// no second pairing code and an unknown address gets nothing.
assert.deepEqual(
  parseWhois({ Node: { Name: 'mymac.tail47c266.ts.net.' }, UserProfile: { LoginName: 'me@example.com' } }),
  { node: 'mymac.tail47c266.ts.net', login: 'me@example.com' },
  'a tailnet peer should be identified by tailscaled, not by matching addresses ourselves',
);
assert.equal(parseWhois(null), null, 'an address tailscale does not know is not a peer');
assert.equal(parseWhois({}), null, 'an empty whois answer is not a peer');
assert.deepEqual(
  parseServeIdentity({ 'tailscale-user-login': 'me@example.com' }),
  { node: null, login: 'me@example.com' },
  'the cloud gateway should consume the identity authenticated by Tailscale Serve',
);
assert.equal(parseServeIdentity({}), null, 'ordinary proxy headers must not invent a Tailscale identity');
const privateTailnet = createTailnetIdentity({ allowedLogins: ['me@example.com'] });
assert.equal(privateTailnet.identifyHeaders({ 'tailscale-user-login': 'ME@example.com' })?.login, 'ME@example.com', 'the configured Tailscale user should pass without another prompt');
assert.equal(privateTailnet.identifyHeaders({ 'tailscale-user-login': 'random@example.com' }), null, 'other tailnet users must stay outside the terminal gateway');

// QR encoding is qrcode-generator's job; this pins that a real pairing link fits
// and that the vendored module is the one the browser will load.
const pairingCode = qrcode(0, 'M');
pairingCode.addData(pairingUrl('https://codingcube.codyh.xyz', 'https://mymac.tail47c266.ts.net', 'K'.repeat(32)));
pairingCode.make();
assert.equal((pairingCode.getModuleCount() - 17) % 4, 0, 'a QR symbol should have a valid version size');
assert.ok(pairingCode.isDark(0, 0), 'the finder pattern should anchor the symbol');
assert.ok(VENDOR_ASSETS.some(([route]) => route === '/vendor/qrcode.mjs'), 'the QR encoder must be vendored for the browser');

// `coding-cube pair` paints the same symbol in a terminal, two module rows per character
// cell. Read the escape sequences back the way a terminal would: swapped halves or a row off
// by one still look like a QR and scan as nothing at all, which is a failure that happens on
// the phone, where there is nothing to read.
const pairLink = pairingUrl('https://codingcube.codyh.xyz', 'https://mymac.tail47c266.ts.net', 'K'.repeat(32));
const painted = readTerminalQr(qrBlock(pairLink));
const encoded = qrModules(pairLink);
assert.deepEqual(painted.slice(0, encoded.length), encoded, 'the painted QR must carry the modules the encoder produced');
assert.ok(painted.at(-1).every((dark) => !dark), 'the half row an odd symbol leaves over is quiet zone, so it stays light');
assert.ok(encoded[0].every((dark) => !dark), 'a camera needs the quiet zone, so the border must survive the halving');

function readTerminalQr(block) {
  const rows = [];
  for (const line of block.split('\n')) {
    const top = [];
    const bottom = [];
    let ink = [false, false];
    for (const piece of line.split('\x1b[')) {
      const match = /^([0-9;]*)m(.*)$/s.exec(piece);
      if (!match) continue;
      const codes = match[1].split(';');
      // `\x1b[38;2;R;G;B;48;2;R;G;Bm` — foreground paints the upper module, background the
      // lower. Anything else on this line is the reset, which paints nothing.
      if (codes[0] === '38') ink = [codes[2] === '0', codes[7] === '0'];
      for (const cell of match[2]) {
        assert.equal(cell, '▀', 'the only glyph in a painted QR is the upper half block');
        top.push(ink[0]);
        bottom.push(ink[1]);
      }
    }
    rows.push(top, bottom);
  }
  return rows;
}

// A face is a whole Herdr window that aims itself at its home tab through its own
// keyboard, because nothing in Herdr's API can aim one client (see herdr-window.js).
assert.deepEqual(HERDR_WINDOW_ARGS, ['--session', 'default'], 'a face is a whole herdr client on the default session, not one attached pane');
assert.deepEqual(
  Object.keys(herdrWindowEnv({ HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1', HERDR_SOCKET_PATH: '/x', PATH: '/bin' })),
  ['PATH'],
  'herdr refuses to start inside a herdr pane, so a window must not inherit one',
);

await checkSteering();
checkStartup();
checkSwipeGate();
checkSwipeNeighbours();

const settled = integrateDamped(0, MAX_ANGULAR_SPEED, SETTLE_SECONDS);
assert.equal(SETTLE_SECONDS, 10, 'momentum should damp for ten seconds by default');
assert.equal(MAX_SETTLE_SECONDS, 300, 'momentum slider should still reach five minutes');
assert.ok(Math.abs(settled.velocity - STOP_SPEED) < 1e-10, 'maximum drift should reach the stop threshold smoothly');
assert.ok(Math.abs(DAMPING - Math.log(600) / 10) < 1e-12, 'ambient drift should use ten-second damping by default');
assert.deepEqual([momentumDuration(0), momentumDuration(50), momentumDuration(100)], [0, 30, 300], 'momentum slider should use a hyperbolic scale');
assert.ok(Math.abs(momentumDuration(momentumSliderValue(10)) - 10) < 1e-10, 'slider should represent the ten-second default');

const fling = dragVelocity(12, -6, 16);
assert.ok(Math.abs(fling.x - 105) < 1e-10 && Math.abs(fling.y - 210) < 1e-10, 'drag velocity should preserve gesture direction and timing');
assert.ok(Math.hypot(...Object.values(dragVelocity(1000, 1000, 8))) - MAX_DRAG_ANGULAR_SPEED < 1e-10, 'drag velocity should be capped');
const dragSettled = integrateDamped(0, MAX_DRAG_ANGULAR_SPEED, SETTLE_SECONDS, DRAG_DAMPING);
assert.ok(Math.abs(dragSettled.velocity - DRAG_STOP_SPEED) < 1e-10, 'drag inertia should settle in ten seconds by default');
checkTwoInputSpace();

checkTerminalHistory();

const webOrigin = 'https://cube.example';
const token = 'test-pairing-token';
const runtime = createRuntime({
  host: '127.0.0.1',
  port: 0,
  shell: '/bin/sh',
  webOrigin,
  token,
  tailnet: {
    identifyHeaders: (headers) => headers['tailscale-user-login'] === 'me@example.com' ? { login: 'me@example.com' } : null,
    identify: async () => null,
  },
});

try {
  const { host, port } = await runtime.start();
  const httpBase = `http://${host}:${port}`;
  const wsBase = `ws://${host}:${port}`;

  assert.equal((await fetch(`${httpBase}/health`, { headers: { origin: webOrigin } })).status, 401, 'the hosted UI must pair before reaching the host');
  const allowedOrigin = await fetch(`${httpBase}/health?token=${token}`, { headers: { origin: webOrigin } });
  assert.equal(allowedOrigin.status, 200);
  assert.equal(allowedOrigin.headers.get('access-control-allow-origin'), webOrigin, 'the paired hosted UI should receive CORS access');
  assert.equal((await fetch(`${httpBase}/health`, { headers: { origin: 'https://evil.example' } })).status, 403, 'unconfigured sites must be rejected');
  const preflight = await fetch(`${httpBase}/health`, { method: 'OPTIONS', headers: { origin: webOrigin } });
  assert.equal(preflight.status, 204, 'private-network preflights should succeed for the configured UI');
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

  // Anything arriving over a tailnet is remote even though the proxy dials from loopback.
  const forwarded = { 'x-forwarded-for': '100.64.0.5' };
  assert.equal((await fetch(`${httpBase}/health`, { headers: forwarded })).status, 401, 'a forwarded request must pair even without an Origin header');
  assert.equal((await fetch(`${httpBase}/api/host/info`, { headers: forwarded })).status, 401, 'forwarded API access must pair');
  assert.equal(
    (await fetch(`${httpBase}/health`, { headers: { ...forwarded, origin: webOrigin, 'tailscale-user-login': 'me@example.com' } })).status,
    200,
    'the hosted cube should work immediately for the identity authenticated by Tailscale Serve',
  );
  assert.equal(
    (await fetch(`${httpBase}/health`, { headers: { ...forwarded, origin: webOrigin, 'tailscale-user-login': 'random@example.com' } })).status,
    401,
    'an unapproved identity must not gain a shell merely by knowing the gateway address',
  );
  assert.equal((await fetch(`${httpBase}/health?token=${token}`, { headers: forwarded })).status, 200, 'a paired phone should reach the host over the tailnet');
  assert.equal((await fetch(`${httpBase}/`, { headers: forwarded })).status, 200, 'the app shell must load before a phone can present its pairing code');
  assert.equal((await fetch(`${httpBase}/health`)).status, 200, 'local tools share the trust domain of the shells they open');

  const hostInfo = await fetch(`${httpBase}/api/host/info?token=${token}`, { headers: forwarded });
  assert.equal(hostInfo.status, 200);
  assert.equal(hostInfo.headers.get('cache-control'), 'no-store', 'pairing details must never be cached');
  assert.equal((await hostInfo.json()).exposed, false, 'a loopback-only host should not advertise a tailnet address');

  // A page on any other origin — including another localhost port — must not be
  // able to read the pairing code, which is the one credential for remote access.
  const leaked = await (await fetch(`${httpBase}/api/host/info`, { headers: { origin: 'http://localhost:3000' } })).json();
  assert.equal(leaked.token, null, 'a cross-origin page must not be handed the pairing code');

  // DNS rebinding: a remote site resolving to loopback controls only its own
  // Origin and Host headers, and neither may grant it access.
  const rebound = await rawRequest(host, port, { Host: 'evil.example', Origin: 'http://evil.example' }, '/api/host/info');
  assert.match(rebound, /^HTTP\/1\.1 403/, 'a rebound origin must not reach the host by claiming its own Host header');
  assert.doesNotMatch(rebound, new RegExp(token), 'a rebound origin must never see the pairing code');
  const reboundSocket = await rawRequest(host, port, {
    Host: 'evil.example',
    Origin: 'http://evil.example',
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version': '13',
  }, '/ws/pty?face=0&slot=0');
  assert.doesNotMatch(reboundSocket, /101 Switching Protocols/, 'a rebound origin must never open a terminal');

  const home = await fetch(`${httpBase}/`);
  assert.equal(home.status, 200, 'index should be served');
  const homeSource = await home.text();
  assert.match(homeSource, /Coding Cube/, 'index should contain the app shell');
  assert.match(homeSource, /zero-gravity/, 'settings should expose the zero-gravity toggle');
  assert.match(homeSource, /id="air-swipe" type="checkbox"/, 'settings should expose the opt-in air swipe');
  assert.match(homeSource, /Attach a computer/, 'an unattached cube should offer a computer');
  assert.doesNotMatch(homeSource, /No computer attached/, 'which is an invitation, not a fault report');
  assert.match(homeSource, /install\.sh \| sh/, "onboarding should be one pasteable line, not a build procedure");
  assert.doesNotMatch(homeSource, /npm install|npm start/, "a visitor has not cloned a repo, so do not tell them to build one");
  assert.match(homeSource, /id="connect-panel" popover/, 'the connect flow should be light-dismiss, never a blocking gate');
  assert.match(homeSource, /id="connect-host"[^>]*placeholder="[^"]*ts\.net[^"]*"/, 'the connect form should ask for a computer address');
  assert.match(homeSource, /id="host-list"/, 'the panel should list the computers you can switch between');
  assert.match(homeSource, /id="host-add"/, 'adding a computer should be an explicit action');
  assert.match(homeSource, /id="connect-token"/, 'the connect form should ask for a pairing code');
  assert.match(homeSource, /id="key-row"/, 'phones need keys a soft keyboard cannot produce');
  assert.match(homeSource, /data-key="ctrl"[^>]*aria-pressed/, 'the sticky ctrl key should report its armed state');
  assert.match(homeSource, /rel="manifest" href="\/manifest\.webmanifest"/, 'the cube should be installable on a phone');
  assert.match(homeSource, /id="desktop-shells" href="http:\/\/127\.0\.0\.1:8064\/"/, 'the desktop-shells action should open the local workspace');
  assert.match(homeSource, /id="net"/, 'the unfolded cube is how you get from face to face');
assert.match(homeSource, /viewport-fit=cover/, 'mobile layout should respect device safe areas');
  assert.doesNotMatch(homeSource, /<dialog|companion-gate/, 'a missing host must not block the cube with a menu');
  assert.match(homeSource, /id="workspace-live"[^>]*aria-live="polite"/, 'lifecycle changes must be announced without interrupting terminal input');
  assert.match(homeSource, /id="host-policy"/, 'when a workspace sleeps should be stated, not discovered');
  assert.doesNotMatch(homeSource, /HerdR, Pi, terminals/, 'the connection UI should not explain internal architecture');
  assert.doesNotMatch(homeSource, /companion|Interactive preview/i, 'the product should speak of a computer you own, not a companion');
  assert.match(homeSource, /id="swipe-ready"[^>]*aria-hidden="true"/, 'air swipe should show it sees a hand before it acts');
  assert.match(homeSource, /id="air-swipe-settings"[^>]*hidden/, 'air swipe stays out of sight until the browser is known to support it');
  assert.doesNotMatch(homeSource, /hand-cursor|hand-sensitivity|Pinch/, 'the pointer-style hand control is gone');

  const manifest = await fetch(`${httpBase}/manifest.webmanifest`);
  assert.equal(manifest.status, 200, 'the manifest should be served');
  assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/, 'the manifest needs its own media type to install');
  assert.equal((await manifest.json()).display, 'standalone', 'an installed cube should not render browser chrome');
  const icon = await fetch(`${httpBase}/icons/icon-192.png`);
  assert.equal(icon.headers.get('content-type'), 'image/png', 'icons must not be served as a download');

  const styles = await (await fetch(`${httpBase}/styles.css`)).text();
  assert.match(styles, /\(max-height: 520px\) and \(pointer: coarse\)/, 'short landscape phones should use the mobile controls');
  assert.match(styles, /\.swipe-ready \{[^}]*pointer-events: none/s, 'the ready glow must never take a click meant for the cube');
  assert.match(styles, /\.air-swipe-settings\[hidden\] \{ display: none; \}/, 'an unsupported browser must not see the air swipe setting');
  assert.match(styles, /@media \(hover: hover\)/, 'hover states must not stick after a tap');
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[^@]*animation: none/s, 'a wake should become a state swap when motion is not wanted');
  assert.match(styles, /url\("\/fonts\/rubik\.woff2"\)/, 'the typeface should be served from here, not from a third party');
  assert.equal((await fetch(`${httpBase}/fonts/rubik.woff2`)).status, 200, 'the typeface should be served');
  assert.match(styles, /\.host-list i\[data-tone="bad"\]/, 'a workspace row should carry its own state dot');
  assert.match(styles, /\.host-list small b \{/, 'state is named in words, never encoded by the dot alone');

  // Deploys are invisible to returning visitors if the app can be cached without
  // revalidating, and these filenames carry no content hash.
  const headers = await readFile(new URL('../site/dist/_headers', import.meta.url), 'utf8');
  assert.match(headers, /^\/\*\n(?:.*\n)*?  Cache-Control: no-cache$/m, 'app assets must revalidate so a deploy reaches people');
  assert.match(styles, /\.panel\.is-focused \.terminal-surface[^{]*\{[^}]*touch-action: pan-y/s, 'scrollback should pan under a finger on the focused face');
  assert.match(styles, /body\.is-keyboard\s*\{[^}]*--cube:/s, 'the cube should shrink to fit above the soft keyboard');
  assert.doesNotMatch(styles, /max-height: calc\(100vh/, 'panel heights should follow the dynamic viewport on phones');

  const script = await fetch(`${httpBase}/app/terminals.js`);
  assert.equal(script.status, 200, 'terminal client should be served');
  const terminalSource = await script.text();
  assert.match(terminalSource, /AttachAddon/, 'official attach addon should be used');
  assert.match(terminalSource, /WebglAddon/, 'official WebGL addon should be used');
  assert.match(terminalSource, /attachCustomKeyEventHandler/, 'terminal should install the command-key bindings');
  assert.match(terminalSource, /Math\.min\(1000 \* 2 \*\* entry\.failures\+\+, 60_000\)/, 'terminal retries should back off to a one-minute ceiling');
  assert.match(terminalSource, /AWS login required\. Run `aws login`, then type retry here\./, 'expired AWS login should require explicit recovery instead of reconnecting');
  const windowActivity = terminalSource.match(/setWindowActive\(active\) \{([\s\S]*?)\n  \}/)?.[1] || '';
  assert.doesNotMatch(windowActivity, /ws\.close\(\)/, 'switching tabs should preserve terminal sockets and screen state');
  assert.match(
    terminalSource,
    /focus\(face\) \{[^}]*entry\.term\.focus\(\);/s,
    'focus must run inside the tap gesture or iOS will not raise the keyboard',
  );
  assert.match(terminalSource, /beforeinput/, 'sticky ctrl must also work with Android input methods');

  const main = await fetch(`${httpBase}/app/main.js`);
  assert.equal(main.status, 200, 'main client should be served');
  const mainSource = await main.text();
  // Each face is a whole Herdr window with its own sidebar and tab bar, so nothing over
  // the cube restates which tab it is on — it could only ever be the one it opened on.
  assert.doesNotMatch(mainSource, /api\/herdr/, 'a face shows its own window; the page does not narrate Herdr state over it');
  assert.match(mainSource, /await startup\.decide\(activeHost\(\)\);\s*if \(attempt !== connectAttempt\) return;\s*fleet\.attach\(\);/, 'no face opens in Herdr before somebody has said what to open');
  assert.match(mainSource, /space\.bind\(\);\s*connectHost\(\);/, 'every device should try to reach a host');
  assert.doesNotMatch(mainSource, /pointer: fine/, 'phones must not be excluded from pairing');
  assert.match(mainSource, /await fleet\.transport\.probe\(\)/, 'main should delegate reachability to the selected transport');
  const transportSource = await (await fetch(`${httpBase}/app/transport.js`)).text();
  assert.match(transportSource, /AbortSignal\.timeout\(3000\)/, 'an unreachable origin should stop background pairing quickly');
  assert.match(mainSource, /function setConnectionState\(/, 'the UI should track one connection state rather than a preview flag');
  assert.match(mainSource, /desktopShells\.href = hostHttp\('\/'\)/, 'desktop shells should use the shared host URL');
  assert.match(mainSource, /if \(active\) connectHost\(\)/, 'returning to the tab should re-check the host');
  assert.match(mainSource, /if \(!isPageActive\(\)\) return;/, 'sockets closed by backgrounding must not read as a lost host');
  assert.match(mainSource, /location\.href = plan\.directUrl/, 'a host with no secure address should be opened for the user, not described to them');
  // connectHost() runs while this module evaluates, so anything it reads has to be
  // declared above it or the temporal dead zone turns into a silently caught error.
  const handoffWindow = mainSource.indexOf('const HANDOFF_WINDOW_MS');
  assert.ok(handoffWindow > 0 && handoffWindow < mainSource.indexOf('connectHost();'), 'handoff constants must be initialised before the first connect');
  assert.doesNotMatch(mainSource, /companion|showModal/i, 'connection failure should never open a blocking gate');
  assert.doesNotMatch(mainSource, /setInterval/, 'HerdR state should not be polled');
  assert.match(mainSource, /lifecycle\.update\(\{ faces: open \}\)/, 'how many faces are live is the difference between waking and ready');
  assert.match(mainSource, /setDetailInterest\(event\.newState === 'open'/, 'workspace details are refreshed when asked for, never in the background');
  // CLAUDE.md rules 1 and 4: a failure is an operator's, and it belongs in Computers. The page
  // keeps one status line, in the top bar, and has nothing to draw over the cube with.
  const viewportMarkup = homeSource.match(/<main[\s\S]*?<\/main>/)[0];
  assert.doesNotMatch(viewportMarkup, /<button|aria-live|status|banner/, 'nothing about a connection may sit over the cube');
  assert.match(mainSource, /life\.label, life\.elapsed/, 'a wait with no elapsed time is the endless spinner the plan forbids');
  assert.match(mainSource, /action: life\.action/, 'a state with no recovery action is a dead end');
  assert.match(mainSource, /if \(!host\.lastConnected && !host\.token\) return \{ invite: true \}/, 'somebody who never attached a computer is invited to, not told one is missing');
  assert.match(mainSource, /if \(stateChanged\) \{/, 'only a state change reaches the live region');
  // The other half: a workspace with no state has to clear it. Skipping the write instead
  // left a screen reader holding "Sleeping. Never started." on a page that had just
  // decided it has no cloud at all.
  assert.match(
    mainSource,
    /workspaceLive\.textContent = snapshot\.state[\s\S]{0,400}:\s*''/,
    'a workspace with no state must clear the live region, not leave the last sentence in it',
  );
  assert.match(mainSource, /if \(cloud && cloudCancelled\) return;/, 'a cancelled wake must survive a tab switch');

  const lifecycleModule = await fetch(`${httpBase}/app/workspace.js`);
  assert.equal(lifecycleModule.status, 200, 'the lifecycle module should be served');

  const room = await fetch(`${httpBase}/app/room.js`);
  assert.equal(room.status, 200, 'the room should be served');
  assert.doesNotMatch(await room.text(), /u_time|requestAnimationFrame|setInterval/, 'the room is drawn when something changed, never on a clock');
  const looksSource = await (await fetch(`${httpBase}/app/looks.js`)).text();
  const looks = homeSource.match(/const looks = \[([^\]]*)\]/)[1].match(/\w+/g);
  assert.deepEqual(looks, ['hairline', 'graphite', 'lantern', 'clear'], 'the page picks a look before it paints');
  for (const look of looks) {
    assert.match(looksSource, new RegExp(`^  ${look}: \\{ name: `, 'm'), `${look} needs its terminal colours`);
    assert.ok(styles.includes(`:root[data-look="${look}"] {`), `${look} needs its ground and its inks`);
  }
  assert.equal((await fetch(`${httpBase}/paper.webp`)).headers.get('content-type'), 'image/webp', 'the lantern is made of paper');
  checkSolid(Number(styles.match(/perspective: calc\(var\(--cube\) \* ([\d.]+)\)/)[1]));

  // The faces are clear, and clearing what xterm paints behind dim text reaches into these.
  const webglSource = await (await fetch(`${httpBase}/vendor/addon-webgl.mjs`)).text();
  for (const name of ['_rectangleRenderer.value', '_updateRectangle(', 'this._renderer=', 'this._gl=', '.blendFunc(']) {
    assert.ok(webglSource.includes(name), `xterm's renderer should still have ${name}`);
  }
  for (const asset of ['xterm.mjs', 'addon-attach.mjs', 'addon-webgl.mjs']) {
    const response = await fetch(`${httpBase}/vendor/${asset}`);
    assert.equal(response.status, 200, `${asset} should be served locally`);
  }
  const swipeWorker = await fetch(`${httpBase}/app/swipe-worker.js`);
  assert.equal(swipeWorker.status, 200, 'the swipe worker should be served');
  const swipeWorkerSource = await swipeWorker.text();
  assert.match(swipeWorkerSource, /from '\/vendor\/hunch\/4d2deca\/live\.js'/, 'the worker should use the vendored hunch build');
  assert.match(swipeWorkerSource, /https:\/\/models\.codyh\.xyz\/eg2\/[0-9a-f]{12}'/, 'weights should come from a content-addressed URL');
  assert.match(swipeWorkerSource, /caches\?\.open/, 'weights should be kept in Cache Storage after the first download');
  const hunch = await fetch(`${httpBase}/vendor/hunch/4d2deca/live.js`);
  assert.equal(hunch.status, 200, 'hunch should be served locally');
  assert.match(hunch.headers.get('content-type'), /javascript/, 'hunch must be served as a module script');
  assert.match(await hunch.text(), /export \{[^}]*Choice[^}]*Eyes/s, 'the vendored build should export what the worker imports');
  const prompts = await import('../public/app/air-swipe-prompts.js');
  assert.ok(prompts.default.open_hand?.length === 768, 'the open-hand answer needs its prompt vector');
  assert.ok(Object.values(prompts.default).every((vector) => vector.length === 768), 'every answer should be one EmbeddingGemma 2 vector');
  for (const gone of ['/vendor/mediapipe/vision_bundle.mjs', '/models/hand_landmarker.task', '/app/hand-worker.js']) {
    assert.equal((await fetch(`${httpBase}${gone}`, { method: 'HEAD' })).status, 404, `${gone} should be gone with MediaPipe`);
  }

  await rejectsWebSocketOrigin(wsBase);
  await checkHelloOrder(wsBase);
  const slot0 = await openPty(wsBase, 0, 0);
  const slot1 = await openPty(wsBase, 0, 1);
  const ownPane = process.env.HERDR_PANE_ID;
  process.env.HERDR_PANE_ID = 'w1:p1';
  const face4 = await openPty(wsBase, 4, 2);
  if (ownPane === undefined) delete process.env.HERDR_PANE_ID;
  else process.env.HERDR_PANE_ID = ownPane;

  slot0.input('stty size\r');
  await slot0.waitFor('24 80');

  slot0.input('CODING_CUBE_PROBE=alpha; printf "probe:%s:%s:%s\\n" "$CODING_CUBE_FACE" "$CODING_CUBE_SLOT" "$CODING_CUBE_PROBE"\r');
  await slot0.waitFor('probe:0:0:alpha');
  const replay = await openPty(wsBase, 0, 0);
  await replay.waitFor('probe:0:0:alpha');

  slot1.input('printf "probe:%s:%s:%s\\n" "$CODING_CUBE_FACE" "$CODING_CUBE_SLOT" "${CODING_CUBE_PROBE-empty}"\r');
  await slot1.waitFor('probe:0:1:empty');

  face4.input('printf "probe:%s:%s\\n" "$CODING_CUBE_FACE" "$CODING_CUBE_SLOT"\r');
  await face4.waitFor('probe:4:2');
  face4.input('printf "pane:%s:\\n" "${HERDR_PANE_ID-none}"\r');
  await face4.waitFor('pane:none:');

  // A ten-face cube addresses faces 0..9. Before this the grid clamped anything past
  // 5 onto face 5, so faces 7 through 10 would all have shared one terminal.
  const face9 = await openPty(wsBase, 9, 0);
  face9.input('printf "probe:%s:%s\\n" "$CODING_CUBE_FACE" "$CODING_CUBE_SLOT"\r');
  await face9.waitFor('probe:9:0');
  // An eleventh face is clamped onto the tenth rather than opening an eleventh shell:
  // it lands in face 9's existing session and is handed its scrollback.
  const face10 = await openPty(wsBase, 10, 0);
  await face10.waitFor('probe:9:0');

  await rejectsInvalidResize(wsBase);
  await checkStalledDevice(wsBase, runtime.terminalGrid);

  slot0.close();
  replay.close();
  slot1.close();
  face4.close();
  face9.close();
  face10.close();
  await waitUntil(() => runtime.terminalGrid.sessions.size === 0);
  assert.equal(runtime.terminalGrid.sessions.size, 0, 'closing the last browser client should detach its proxy');
  // node-pty 1.1.0 left one /dev/ptmx open per spawn on macOS, and macOS allows 511 of them
  // across every process, so a gateway that ran for weeks could take the whole machine's
  // terminals with it. The runtime is in this process, so its handles are this process's.
  if (process.platform === 'darwin') {
    await waitUntil(() => openPtyHandles() === 0);
    assert.equal(openPtyHandles(), 0, 'a closed terminal must not leave its pty handle open');
  }
  console.log('smoke ok');
} finally {
  await runtime.stop();
}

// transport.js pulls in connection.js, which reads location while it evaluates.
async function importTransport() {
  const previous = globalThis.location;
  try {
    globalThis.location = { origin: 'http://127.0.0.1', protocol: 'http:', hash: '', pathname: '/', search: '' };
    return await import('../public/app/transport.js');
  } finally {
    if (previous === undefined) delete globalThis.location;
    else globalThis.location = previous;
  }
}

// Six faces is a default, not a shape. Everything below is the count being adjustable
// 6..10 without a user who never touches the setting seeing any difference.
// Each of these left a first visit dead, untypeable or stuck, or a microVM billing, and
// each was reproduced before it was fixed.
async function checkStateMachineRegressions() {
  // The demo shell typed the tail of Delete/Home/End into the line as text.
  assert.deepEqual(splitKeys('a\x1b[3~b\x1bOHc\x1b[F\x1bODd'), ['a', 'delete', 'b', 'home', 'c', 'end', '\x1b[D', 'd']);
  assert.deepEqual(splitKeys('\x1b[1;5C\x1b[200~x\x1b[201~'), ['\x1b[1;5C', '\x1b[200~', 'x', '\x1b[201~'],
    'an unknown sequence must stay whole so the editor can ignore it');

  // A stranger's first command was `echo`, and the demo shell answered it in red.
  {
    let written = '';
    let onData = () => {};
    const term = { write: (text) => { written += text; }, onData: (fn) => { onData = fn; return { dispose() {} }; } };
    const shell = createLocalShell({ term, facet: { name: 'Fore' } });
    const typeLine = async (text) => { written = ''; await onData(`${text}\r`); return written; };
    assert.match(await typeLine('echo "hello there" cube'), /hello there cube/, 'echo should print its arguments');
    for (const line of ['echo hi', 'ls', 'git status', 'date', 'history', 'help']) {
      assert.doesNotMatch(await typeLine(line), /\x1b\[31m/, `\`${line}\` must not paint the demo shell red for a first visitor`);
    }
    assert.match(await typeLine('history'), /echo hi[\s\S]*git status/, 'history should list what this face typed');
    shell.dispose();
  }

  // crypto.randomUUID exists only in secure contexts; a plain-http LAN cube threw at load.
  const { createSessionId } = await importTransport();
  const randomUUID = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(crypto), 'randomUUID');
  delete Object.getPrototypeOf(crypto).randomUUID;
  try {
    assert.match(createSessionId('cube-'), /^cube-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    Object.defineProperty(Object.getPrototypeOf(crypto), 'randomUUID', randomUUID);
  }

  // One click on "This computer" from the website, on a machine running nothing, was
  // remembered and every later visit opened on "No computer attached.".
  const data = new Map([['coding-cube.hosts.v1', JSON.stringify({ version: 1, activeOrigin: 'http://127.0.0.1:8064', hosts: {} })]]);
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
  const previous = Object.fromEntries(['location', 'localStorage', 'sessionStorage', 'history'].map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, {
    location: { origin: DEFAULT_WEB_ORIGIN, protocol: 'https:', hash: '', pathname: '/', search: '' },
    localStorage: storage,
    sessionStorage: storage,
    history: { replaceState() {} },
  });
  try {
    const stranger = await import(`../public/app/connection.js?stranger-test=${Date.now()}`);
    assert.equal(stranger.activeHost().kind, 'agentcore', 'a This-computer that never answered must not outlive the visit');
    data.set('coding-cube.hosts.v1', JSON.stringify({ version: 1, activeOrigin: 'http://127.0.0.1:8064', hosts: { 'http://127.0.0.1:8064': { lastConnected: 1 } } }));
    const operator = await import(`../public/app/connection.js?operator-test=${Date.now()}`);
    assert.equal(operator.activeHost().origin, 'http://127.0.0.1:8064', 'a This-computer that has worked stays the choice');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }

  // A cached "working" pane held HealthyBusy to maxLifetime once herdr went quiet for good.
  let alive = true;
  const tracker = createBusyTracker({
    paneIds: ['pane-a'],
    log: () => {},
    runSnapshot: async () => {
      if (!alive) throw new Error('herdr is gone');
      return { result: { snapshot: { panes: [{ pane_id: 'pane-a', agent_status: 'working' }] } } };
    },
  });
  await tracker.seed();
  tracker.setReady(true);
  assert.equal(tracker.report().reason, 'pane');
  alive = false;
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 6 * 60_000;
    const late = tracker.report();
    assert.equal(late.busy, false, 'a working pane nothing has confirmed for the give-up window must not hold the microVM awake');
    assert.equal(late.reason, 'unrecoverable');
    tracker.setAttachedShells(1);
    tracker.noteShellOutput(Date.now());
    assert.equal(tracker.report().reason, 'shell', 'a person typing is fresh evidence and still keeps it up');
  } finally {
    Date.now = realNow;
    tracker.close?.();
  }
}


// The Pages Functions are the minter every stranger's browser actually reaches, and until
// now nothing here loaded them at all: the loopback twin was tested and the deployed one
// was not. These are the invariants that fail closed, so they are the ones worth a check.
async function checkHostedMinter() {
  const { cloudRoute } = await import('../site/lib/cloud.js');
  const call = (env, headers = {}) => cloudRoute('session')({
    request: new Request('https://codingcube.codyh.xyz/session', { headers }),
    env,
  });
  const secrets = {
    CUBE_PAIRING_TOKEN: 'pairing-code',
    CUBE_RUNTIME_ARN: 'arn:aws:bedrock-agentcore:us-east-1:1234:runtime/x',
    CUBE_AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
    CUBE_AWS_SECRET_ACCESS_KEY: 'secret',
  };

  // A deployment with no pairing secret must never mean "no gate".
  const ungated = await call({ ...secrets, CUBE_PAIRING_TOKEN: undefined });
  assert.equal(ungated.status, 503, 'a deployment missing CUBE_PAIRING_TOKEN must fail closed, not open');

  const unpaired = await call(secrets);
  assert.equal(unpaired.status, 401, 'a browser that has never paired gets a 401 and nothing else');
  const refusal = await unpaired.json();
  assert.equal(refusal.code, 'PAIRING_REQUIRED', 'the browser stops retrying on this code rather than hammering the runtime');
  assert.equal(refusal.minter, true, 'a refusal still identifies this origin as the minter, or the page goes looking elsewhere');

  // cbd27f7: authenticate before reading configuration. Whether this deployment holds AWS
  // keys is not a question an unpaired caller gets to ask.
  const unpairedAndUnconfigured = await call({ CUBE_PAIRING_TOKEN: 'pairing-code' });
  assert.equal(unpairedAndUnconfigured.status, 401, 'a missing runtime ARN must not leak out ahead of the pairing gate');

  const paired = await call(secrets, { 'x-cube-token': 'pairing-code' });
  assert.equal(paired.status, 200, 'the pairing code in a header is what opens the door');
  const session = await paired.json();
  assert.deepEqual(
    Object.keys(session).sort(),
    Object.keys(sessionReply({ sessionId: 's', runtimeArn: 'a', region: 'r', qualifier: 'q', expiresIn: 300 })).sort(),
    'the hosted minter answers /session with the shared shape, not a dialect of it',
  );
  assert.equal(session.refreshAfterSeconds, session.expiresIn - 30, 'the browser is told to re-mint before the URL expires');
  assert.equal(
    Object.keys(mintReply({ url: 'u', shellId: 'face-1', sessionId: 's', expiresIn: 300, mintedAt: 0 })).length,
    6,
    'mint replies stay the six fields the transport reads',
  );

  const noSecrets = await call({ CUBE_PAIRING_TOKEN: 'pairing-code' }, { 'x-cube-token': 'pairing-code' });
  assert.equal(noSecrets.status, 503, 'a paired caller on a deployment with no AWS keys is told to act, not retried at');
  assert.equal((await noSecrets.json()).code, 'AWS_LOGIN_REQUIRED', 'a revoked key and an expired login are one state to the interface');

  const posted = await cloudRoute('mint')({
    request: new Request('https://codingcube.codyh.xyz/mint', { method: 'POST', headers: { 'x-cube-token': 'pairing-code' } }),
    env: secrets,
  });
  assert.equal(posted.status, 405, 'the minter answers GET and HEAD only');
}

async function checkFaceCount() {
  assert.equal(DEFAULT_FACE_COUNT, 6, 'the shipped cube is six faces and stays six for anyone who never asks');
  assert.equal(MIN_FACE_COUNT, 6, 'below six the shape stops being a cube at all');
  assert.equal(DEFAULT_FACE_COUNT, CANONICAL_DEFAULT_FACE_COUNT);
  assert.equal(MIN_FACE_COUNT, CANONICAL_MIN_FACE_COUNT);
  // Measured, not read off a docs page: spike/RESULTS.md T-10 opened twelve shells
  // across two sessions on one runtime, which is what proved the cap is per SESSION.
  // One workspace is one session, so ten is the hard ceiling on faces.
  assert.equal(MAX_FACE_COUNT, 10, 'AgentCore allows ten concurrent shells per runtime session (spike/RESULTS.md T-10)');
  assert.equal(MAX_FACE_COUNT, CANONICAL_MAX_FACE_COUNT);
  assert.equal(MAX_FACES, MAX_FACE_COUNT, 'geometry imports the canonical measured ceiling');
  assert.equal(clampFaceCount, canonicalClampFaceCount, 'the server re-exports the canonical clamp instead of implementing another one');
  assert.deepEqual(clampFaceCount(undefined), { faces: 6, requested: null, clamped: false }, 'a client that never mentions faces must get exactly today\'s cube');
  assert.deepEqual(clampFaceCount('8'), { faces: 8, requested: 8, clamped: false }, 'the count arrives as a query string and must survive the trip');
  assert.deepEqual(clampFaceCount(11), { faces: 10, requested: 11, clamped: true }, 'past the ceiling the gateway clamps and says so rather than failing');
  assert.deepEqual(clampFaceCount(2), { faces: 6, requested: 2, clamped: true }, 'under the floor clamps the same way');

  assert.equal(parseHarnessStatus, parseProtocolStatus, 'the harness consumes the production status parser without duplicating it');
  assert.equal(encodeHarnessResize, encodeProtocolResize, 'the harness consumes the production resize codec without duplicating it');
  assert.equal(encodeHarnessStdin, encodeProtocolStdin, 'the harness consumes the production stdin codec without duplicating it');
  const statusCases = [
    { payload: '{not-json', type: 'unparsed' },
    { payload: JSON.stringify({ metadata: { shellId: 'face-1', reconnected: true, bytesDropped: 4 } }), type: 'confirmation' },
    { payload: JSON.stringify({ details: { causes: [{ reason: 'ExitCode', message: '7' }] } }), type: 'exit' },
    { payload: JSON.stringify({ status: 'Failure', reason: 'Nope', code: 'Bad' }), type: 'error' },
  ];
  for (const { payload, type } of statusCases) {
    assert.equal(parseProtocolStatus(new TextEncoder().encode(payload)).type, type, `${type} status frames must classify consistently`);
  }
  const stdin = encodeProtocolStdin(new Uint8Array(65_536));
  assert.equal(stdin.length, 2, 'stdin beyond one payload is split before it reaches the service');
  assert.ok(stdin.every((frame) => frame[0] === SHELL_CHANNEL.STDIN && frame.length <= 65_536));

  const { clampFaceCount: clampInBrowser, createShellTransport, MAX_FACE_COUNT: BROWSER_MAX } = await importTransport();
  assert.equal(BROWSER_MAX, MAX_FACE_COUNT, 'the browser imports the canonical measured ceiling');
  assert.equal(clampInBrowser, canonicalClampFaceCount, 'the browser transport re-exports the canonical clamp');
  const transport = createShellTransport({
    sessionId: 'cube-test-12345678-1234-1234-1234-123456789012',
    scrollback: null,
    mintUrl: async () => 'wss://example.test/',
    ensureWorkspace: async () => ({ state: 'ready', faces: [] }),
  });
  assert.equal(transport.faces, 6, 'a transport nobody configured is a six-face cube');
  assert.deepEqual(
    [...transport.encodeResize(79.9, 24.8)],
    [...encodeProtocolResize(79.9, 24.8)],
    'the production transport uses the shared resize codec',
  );
  assert.equal(transport.shellIdFor(0), 'face-1', 'the faceOffset 1 rule is unchanged');
  assert.equal(transport.shellIdFor(9), 'face-10', 'the tenth face is face-10, not a new id scheme');
  assert.throws(
    () => transport.openTerminal(10),
    /10 concurrent shells/,
    'the eleventh shell must be refused here with the real reason, not left to fail at the WebSocket handshake',
  );
  assert.equal(createShellTransport({
    sessionId: 'cube-test-12345678-1234-1234-1234-123456789012',
    scrollback: null,
    faces: 12,
    mintUrl: async () => 'wss://example.test/',
    ensureWorkspace: async () => ({ state: 'ready', faces: [] }),
  }).faces, 10, 'a transport asked for twelve faces settles at the ceiling instead of throwing');
  assert.throws(
    () => createShellTransport({ mintUrl: async () => 'wss://example.test/' }),
    /mnt\/workspace/,
    'ensureWorkspace stays REQUIRED: a shell opened before the mount exists loses all work at idle timeout',
  );

  // The browser asks for a count on the one call it already makes, and the gateway
  // hands it to the container. A dropped parameter here is a cube that silently
  // refuses to widen.
  const asked = [];
  const routes = createCloudRoutes({ minter: { prepare: async (options) => { asked.push(options); return { ok: true }; } } });
  await routes({}, collectResponse(), new URL('http://gateway.test/prepare?sessionId=s&faces=9'), undefined);
  assert.equal(asked[0].faces, '9', '/prepare must forward the requested face count to the minter');
  await routes({}, collectResponse(), new URL('http://gateway.test/prepare?sessionId=s'), undefined);
  assert.equal(asked[1].faces, null, 'a /prepare with no faces parameter must stay exactly the call it is today');
  const mintSource = await readFile('src/server/cloud/mint.js', 'utf8');
  assert.match(mintSource, /invokeRuntime\(target, \{ op, faces: request\.faces \}\)/, 'the clamped count must reach the container in the invocation body');
  // Asserted on the shared reply builder rather than grepped out of one minter's source:
  // both the loopback gateway and the hosted Pages Functions answer /prepare through this,
  // so a clamp that stopped being reported would fail here for whichever one dropped it.
  const clamped = prepareReply({
    sessionId: 'cube-test-12345678-1234-1234-1234-123456789012',
    json: { state: 'ready', faces: [] },
    request: clampFaceCount(99),
    elapsedMs: 0,
  });
  assert.equal(clamped.facesClamped, true, 'a clamp the user did not ask for must be reported in the response');
  assert.equal(clamped.facesRequested, 99, 'the response must say what was asked for, not only what was served');
  assert.equal(clamped.faceCount, MAX_FACE_COUNT, 'a clamped request settles at the measured ceiling');
  assert.match(
    await readFile('src/server/agentcore.js', 'utf8'),
    /stateResponse\(op, body\?\.faces\)/,
    'the container gateway must honour the count the invocation carries',
  );
  assert.match(
    await readFile('src/server/terminal-grid.js', 'utf8'),
    /FACE_MAX = MAX_FACE_COUNT - 1/,
    'the grid bound must follow the measured ceiling rather than keep a second copy of it',
  );

  // Growing and shrinking against a herdr that really mutates its snapshot, so "never
  // removes" is measured rather than reviewed.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-faces-'));
  try {
    const herdr = await writeFakeHerdr(directory);
    const idle = createRuntime({ host: '127.0.0.1', port: 0, herdr: herdr.executable });
    await idle.start();
    await idle.stop();
    assert.deepEqual(await herdr.creations(), [], 'running the gateway must not add tabs to Herdr; only opening a face may');
    const six = await ensureCubeWorkspace(herdr.executable, 'Coding Cube', directory);
    assert.equal(six.length, 6, 'the default is still six tabs and six faces');

    const ten = await ensureCubeWorkspace(herdr.executable, 'Coding Cube', directory, 10);
    assert.equal(ten.length, 10, 'asking for ten faces must produce ten');
    assert.deepEqual(ten.slice(0, 6).map(({ paneId }) => paneId), six.map(({ paneId }) => paneId), 'growing must not disturb the faces that were already open');

    const shrunk = await ensureCubeWorkspace(herdr.executable, 'Coding Cube', directory, 6);
    assert.equal(shrunk.length, 6, 'shrinking renders six faces');
    // The whole point: Face 9 may hold an agent mid-task. Hiding it is a rendering
    // decision; closing its tab would destroy work with no way back.
    assert.equal(await herdr.tabCount(), 10, 'shrinking the cube must never remove a tab');
    assert.deepEqual(await herdr.creations(), ['1', ...Array.from({ length: 9 }, (_, face) => `Face ${face + 2}`)], 'nothing may be created twice and nothing may be closed');

    const regrown = await ensureCubeWorkspace(herdr.executable, 'Coding Cube', directory, 10);
    assert.deepEqual(regrown.map(({ paneId }) => paneId), ten.map(({ paneId }) => paneId), 'growing back must reattach the same panes, not fresh ones');

    const envelope = { result: { snapshot: JSON.parse(await readFile(herdr.statePath, 'utf8')) } };
    assert.equal(countCubeFaces(envelope), 10, 'the tabs that exist are what the workspace holds, whatever is being rendered');
    assert.equal(selectCubeFaces(envelope, 'Coding Cube', 6).length, 6, 'a rendered cube is exactly the count asked for');
    // /ping judges panes, and a hidden pane can still hold a working agent. Scoping
    // sleep to the visible faces would make shrinking the cube a way to sleep a
    // microVM out from under an agent that is mid-task.
    assert.equal(sessionPaneIds(envelope).length, 10, 'hidden faces must stay inside the scope that keeps the machine awake');
    // One hidden face whose pane died must not take the six visible ones down with it.
    const broken = { result: { snapshot: { ...envelope.result.snapshot, panes: envelope.result.snapshot.panes.filter(({ tab_id }) => tab_id !== 'w1:t8') } } };
    assert.equal(countCubeFaces(broken), 7, 'a face missing its pane ends the count instead of poisoning the snapshot');
    assert.equal(selectCubeFaces(broken, 'Coding Cube', 6).length, 6, 'a six-face cube must keep rendering while a hidden face is broken');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  assert.deepEqual(
    cubeSetupPlan({ result: { snapshot: { workspaces: [], tabs: [] } } }, 'Coding Cube', 10),
    { workspaceId: null, renameTabId: null, createFaces: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    'a ten-face cube provisions ten tabs on a machine that has never had one',
  );
  // The snapshot herdr 0.8.2 actually returns. The first nine workspaces and the first
  // nine tabs of each carry a "[n] " switch hint in front of the label they were created
  // with; the tenth onward is undecorated, so a wide cube mixes both spellings. Matching
  // those labels literally is what broke the cube: no face resolved, a workspace numbered
  // 1-9 reported "found 0", and the heal above then provisioned a SECOND "Coding Cube"
  // on every attach, because the plan could not see the first one either.
  const decorated = (faces) => ({
    result: {
      snapshot: {
        workspaces: [{ workspace_id: 'w1', label: '[1] Coding Cube', number: 1 }],
        tabs: Array.from({ length: faces }, (_, index) => ({
          tab_id: `w1:t${index + 1}`,
          workspace_id: 'w1',
          number: index + 1,
          label: index < 9 ? `[${index + 1}] Face ${index + 1}` : `Face ${index + 1}`,
        })),
        panes: Array.from({ length: faces }, (_, index) => ({
          pane_id: `w1:p${index + 1}`,
          tab_id: `w1:t${index + 1}`,
          terminal_id: `term-${index + 1}`,
        })),
      },
    },
  });
  assert.equal(countCubeFaces(decorated(10)), 10, 'herdr\'s "[n] " switch hint is not part of the name a face was given');
  assert.deepEqual(
    selectCubeFaces(decorated(6), 'Coding Cube', 6).map(({ pane }) => pane.terminal_id),
    Array.from({ length: 6 }, (_, index) => `term-${index + 1}`),
    'every face must resolve through the prefix, whatever number herdr gave it',
  );
  assert.deepEqual(
    cubeSetupPlan(decorated(6), 'Coding Cube', 6),
    { workspaceId: 'w1', renameTabId: null, createFaces: [] },
    'a decorated workspace is the cube\'s own workspace, not a reason to build another one',
  );
  assert.equal(plainLabel({ label: '[1] Face 1', number: 1 }), 'Face 1', 'a face\'s tab is matched by the name it was given, not herdr\'s keyboard hint');
  // A name somebody really chose keeps its brackets: the prefix is only ever stripped
  // when it is that tab's own number.
  assert.equal(plainLabel({ label: '[3] notes', number: 1 }), '[3] notes', 'a bracketed name a human chose must survive');
  assert.doesNotMatch(
    await readFile('src/server/herdr-state.js', 'utf8'),
    /'tab',\s*'close'/,
    'nothing in the workspace layer may close a tab: the count is what is rendered, not what exists',
  );
}

// A key typed before Herdr is listening is lost, and the ones after it land in whatever
// pane the window opened on, which can be a working agent. So every key waits for the
// answer to the one before, and silence means nothing more is typed.
async function checkSteering() {
  const steer = (keys, still = true) => {
    const typed = [];
    const events = [];
    let say;
    const control = steerWindow(0, {
      onData: (listener) => {
        say = listener;
        return () => { say = () => {}; };
      },
      write: (key) => typed.push(key),
      shrink: () => {
        events.push('shrink');
        return 23;
      },
      confirm: async () => still,
      onDone: () => events.push('done'),
      onGiveUp: (why, again) => events.push(`${why}; again: ${again}`),
      keys,
    });
    return { typed, events, control, say: (text) => say(text) };
  };
  const keys = steerToPane({ paneId: 'w1:p1', above: 2 });
  assert.deepEqual(keys, ['\x02', 'g', '/', 'w1:p1', '\x1b[B', '\x1b[B', '\r'], 'an exact tab is found by pane id, past the rows that only share its prefix');

  const window = steer(keys);
  window.control.input('first ');
  window.control.input('\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\');
  window.control.input('\x1b[?1;2c');
  assert.deepEqual(window.typed.splice(0), ['\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\', '\x1b[?1;2c'], 'Herdr waits for what the terminal itself answers, and only for that');
  window.say('\x1b[?1049h');
  await sleep(400);
  assert.deepEqual(window.typed, [], 'the alternate screen opens before the client is connected, so it is not an invitation to type');
  window.say('\x1b[?2026h machines');
  await waitUntil(() => window.typed.length === 1);
  assert.deepEqual(window.typed, ['\x02'], 'the first drawn frame is');
  assert.equal(window.control.busy, true, 'its size is left alone while it types');
  window.control.input('\x1b[<35;12;4M');
  window.say('\x1b[?2026h spaces');
  await sleep(120);
  assert.deepEqual(window.typed, ['\x02'], 'nothing follows a prefix that was not taken');
  window.say('\x1b[<1u\x1b[>31u');
  window.say('\x1b[<1u\x1b[>7u');
  await waitUntil(() => window.typed.length === 2);
  assert.deepEqual(window.typed, ['\x02', '\x02'], 'a prefix Herdr dropped again is typed again, not followed by a key that would reach the pane');
  window.say('\x1b[<1u\x1b[>31u');
  await waitUntil(() => window.typed.length === 3);
  assert.equal(window.typed[2], 'g', 'Go to follows a prefix that held');
  window.say('\x1b[?2026h\x1b[2;4H─ G');
  await sleep(120);
  assert.equal(window.typed.length, 3, 'half a title is not an open picker');
  window.say('o\x1b[2;9Hto ─');
  assert.equal(window.typed[3], '/', 'the search starts once the picker has the keyboard, however its title was cut up');
  await waitUntil(() => window.typed.at(-1) === '\r');
  window.typed.length = 0;
  const frame = (text) => `\x1b[?2026h${text}\x1b[?2026l`;
  window.say(frame('\x1b[2;20Hbusy behind the picker\x1b[5;1Hbusy'));
  assert.deepEqual(window.events, [], 'a program drawing beside the picker does not mean it has closed');
  window.say(frame('\x1b[2;1H$ npm test, the tab it came from'));
  assert.deepEqual(window.events, ['shrink'], 'a picker that is drawn over has closed');
  window.say(frame('\x1b[1;1Hthe tab it came from, still busy'));
  window.control.input('second');
  assert.deepEqual(window.typed, [], 'the tab it came from can be drawn once more before it moves');
  window.say('\x1b[?2004h\x1b[?2026h');
  assert.deepEqual(window.typed, [], 'nor is it there before the whole frame is');
  window.say('\x1b[24;1Hthe tab it came from, at an earlier size\x1b[?2026l');
  await sleep(20);
  assert.deepEqual(window.typed, [], 'nor does an answer to an earlier size count');
  window.say('\x1b[?2004h\x1b[?2026h\x1b[23;1Hits own tab\x1b[?2026l');
  await waitUntil(() => window.events.length === 2);
  assert.deepEqual(window.events, ['shrink', 'done']);
  assert.deepEqual(window.typed.filter(Boolean), ['first ', 'second'], 'what was typed arrives, once, in order, and the mouse does not');
  window.control.input('third');
  assert.equal(window.typed.at(-1), 'third', 'and from then on goes straight through');

  const short = { cols: 28, rows: 10 };
  const fresh = steer(keys);
  assert.deepEqual(windowSize(fresh.control, short), { cols: 28, rows: 12 }, 'a short window is made tall enough for the picker');
  assert.deepEqual(windowSize(fresh.control, { cols: 80, rows: 24 }), { cols: 80, rows: 24 }, 'any other is left alone');
  assert.deepEqual([windowSize(window.control, short), windowSize(null, short)], [short, short], 'and it is its own size once it has arrived');
  fresh.control.stop();

  const deaf = steer(keys);
  deaf.say(frame(' '));
  await waitUntil(() => deaf.typed.length === 1);
  deaf.control.input('x'.repeat(1024 * 1024 + 1));
  assert.deepEqual(deaf.typed, ['\x02'], 'nothing is typed at a Herdr that has not answered');
  assert.deepEqual(deaf.events, ['Herdr did not open before too much was typed; again: true'], 'what is held has a limit, at any point');

  // The picker lost its row on the way, and Enter went to the one that moved up.
  const moved = steer(keys, false);
  moved.control.input('held');
  moved.say('\x1b[?2026h');
  await waitUntil(() => moved.typed.length === 1);
  moved.say('\x1b[>31u');
  await waitUntil(() => moved.typed.length === 2);
  moved.say('\x1b[2;5H Go to ─');
  await waitUntil(() => moved.typed.at(-1) === '\r');
  moved.say(frame('\x1b[2;5Hsomebody else\'s'));
  moved.say(`\x1b[?2004h${frame('\x1b[23;1Hsomebody else\'s tab')}`);
  await waitUntil(() => moved.events.length === 2);
  assert.deepEqual(moved.events, ['shrink', 'Herdr did not keep its tab where it was; again: true']);
  assert.ok(!moved.typed.includes('held'), 'the wrong tab is not typed into');

  const silent = steer(keys);
  silent.control.input('held');
  silent.control.input('x'.repeat(1024 * 1024));
  silent.control.input('late');
  const stopped = steer(keys);
  stopped.control.input('held');
  stopped.control.stop();
  stopped.control.input('late');
  assert.deepEqual([silent.typed, stopped.typed], [[], []], 'a window that never arrived is never typed into');
}

function checkStartup() {
  const tab = (id, tabId, workspace, label, number, status) => ({ id, tabId, workspace, label, number, status });
  const rows = [
    tab('w1:p1', 'w1:t1', 'w1', '[1] Idle one', 4, 'idle'),
    tab('w1:p12', 'w1:t2', 'w1', '[2] Busy', 9, 'working'),
    tab('w2:p1', 'w2:t1', 'w2', '7', 7, null),
    tab('w2:p2', 'w2:t2', 'w2', 'Stuck', 8, 'blocked'),
    tab('w2:p3', 'w2:t3', 'w2', 'Newer idle', 9, 'idle'),
  ];
  const envelope = {
    result: {
      snapshot: {
        workspaces: [{ workspace_id: 'w1', label: '[1] site', number: 3 }, { workspace_id: 'w2', label: 'Coding Cube', number: 5 }],
        tabs: rows.map((row) => ({ tab_id: row.tabId, workspace_id: row.workspace, label: row.label, number: row.number, agent_status: row.status ?? 'unknown' })),
        panes: rows.map((row) => ({ pane_id: row.id, tab_id: row.tabId, workspace_id: row.workspace, cwd: '/code/notes', ...(row.status && { agent: 'claude' }) })),
        agents: rows.filter((row) => row.status).map((row, index) => ({ pane_id: row.id, state_change_seq: index })),
        layouts: [],
      },
    },
  };
  const tabs = listHerdrTabs(envelope);
  assert.deepEqual(tabs.map(({ name }) => name), ['Stuck', 'Busy', 'Newer idle', 'Idle one', 'notes'], 'whoever needs a person comes first, then whoever changed last, and an unnamed tab is called by its folder');
  assert.deepEqual(tabs[1], { id: 'w1:t2', name: 'Busy', workspace: 'site', own: false, agent: 'claude', status: 'working', panes: 1 }, 'a tab is described by what tells it apart, and no more');
  assert.equal(tabs[0].own, true, 'the cube\'s own workspace is marked, so it is not offered as somebody else\'s');
  assert.deepEqual(locateTab(envelope, 'w1:t2'), { paneId: 'w1:p12', above: 0 }, 'a longer pane id is its own search');
  envelope.result.snapshot.tabs.reverse();
  assert.deepEqual(locateTab(envelope, 'w1:t1'), { paneId: 'w1:p1', above: 1 }, 'a tab moved below one sharing its id prefix is a row further down');
  assert.equal(locateTab(envelope, 'w9:t9'), null, 'a closed tab has no location');
  const before = locateTab(envelope, 'w1:t1');
  assert.equal(stillLocated(envelope, before), true);
  const without = (id) => ({ result: { snapshot: { ...envelope.result.snapshot, panes: envelope.result.snapshot.panes.filter(({ pane_id }) => pane_id !== id) } } });
  assert.equal(stillLocated(without('w1:p1'), before), false, 'a pane that closed is no longer there, though a longer id still matches its own');
  assert.equal(stillLocated(without('w1:p12'), before), false, 'nor is it where it was once the row above it has closed');
  const faces9 = structuredClone(envelope);
  const [decoy, face1] = faces9.result.snapshot.tabs.filter(({ tab_id }) => tab_id === 'w1:t1' || tab_id === 'w2:t1');
  for (const face of [decoy, face1]) face.label = 'Face 1';
  const own = [decoy, face1].find(({ workspace_id }) => workspace_id === 'w2');
  assert.equal(locateFace(faces9, 'Coding Cube', 0).paneId, own.tab_id.replace('t', 'p'), 'a face is found in the cube\'s own workspace, whatever another one calls its tabs');
  assert.equal(locateFace(faces9, 'Coding Cube', 6), null, 'a face with no tab has no location');

  assert.equal(plainLabel({ label: '[3] Face 3', number: 4 }, 3), 'Face 3', 'the switch hint is a position; the number stops matching it once any tab has closed');

  const faces = [0, 1, 2, 3, 4, 5];
  const open = ['a', 'b', 'c'].map((id) => ({ id }));
  assert.deepEqual(arrange(open, faces), { 0: 'a', 3: 'b', 4: 'c', 2: null, 5: null, 1: null }, 'the three faces in view at rest are filled first');
  assert.deepEqual(arrange(open, faces, { 1: 'a', 0: 'gone', 3: 'shell' }), { 1: 'a', 3: 'shell', 0: 'b', 4: 'c', 2: null, 5: null }, 'a tab stays on the face it had, a chosen plain shell is kept, and a closed tab gives up its place');
  assert.deepEqual(place({ 0: 'a', 1: 'b' }, 0, 'b'), { 0: 'b', 1: 'a' }, 'a tab is only ever on one face, so two faces trade');
  assert.deepEqual(place({ 0: 'shell', 1: 'b' }, 1, 'shell'), { 0: 'shell', 1: 'shell' }, 'plain shells are not one shell, so nothing trades');

  assert.equal(startMode('', false), null, 'a person is asked');
  assert.equal(startMode('', true), 'shell', 'a script is never asked, and never handed somebody\'s live agents');
  assert.equal(startMode('?start=ask', true), 'ask', 'a script can still ask to see the window');
  assert.equal(startMode('?start=nonsense', false), null, 'an unknown answer is no answer');
}

// A herdr that keeps state, so growing, shrinking and growing back are real
// transitions rather than three independent snapshots.
async function writeFakeHerdr(directory) {
  const statePath = path.join(directory, 'snapshot.json');
  const logPath = path.join(directory, 'created.log');
  const scriptPath = path.join(directory, 'herdr.mjs');
  await writeFile(statePath, JSON.stringify({ workspaces: [], tabs: [], panes: [], agents: [] }));
  await writeFile(logPath, '');
  await writeFile(scriptPath, `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const STATE = ${JSON.stringify(statePath)};
const LOG = ${JSON.stringify(logPath)};
const args = process.argv.slice(2).filter((value, index) => !(index < 2 && (value === '--session' || value === 'default')));
const snapshot = JSON.parse(readFileSync(STATE, 'utf8'));
const save = () => writeFileSync(STATE, JSON.stringify(snapshot));
const option = (name) => args[args.indexOf(name) + 1];
const addTab = (workspaceId, label) => {
  const index = snapshot.tabs.length + 1;
  const tab = { tab_id: 'w1:t' + index, workspace_id: workspaceId, label };
  snapshot.tabs.push(tab);
  snapshot.panes.push({ pane_id: 'w1:p' + index, tab_id: tab.tab_id, workspace_id: workspaceId, terminal_id: 'term-' + index });
  appendFileSync(LOG, label + '\\n');
  return tab;
};
if (args[0] === 'api' && args[1] === 'snapshot') {
  process.stdout.write(JSON.stringify({ result: { snapshot } }));
} else if (args[0] === 'workspace' && args[1] === 'create') {
  const workspace = { workspace_id: 'w1', label: option('--label') };
  snapshot.workspaces.push(workspace);
  const tab = addTab('w1', '1');
  save();
  process.stdout.write(JSON.stringify({ result: { workspace, tab } }));
} else if (args[0] === 'tab' && args[1] === 'create') {
  addTab(option('--workspace'), option('--label'));
  save();
  process.stdout.write('{}');
} else if (args[0] === 'tab' && args[1] === 'rename') {
  snapshot.tabs.find(({ tab_id }) => tab_id === args[2]).label = args[3];
  save();
  process.stdout.write('{}');
} else {
  process.stderr.write('unsupported: ' + args.join(' '));
  process.exit(2);
}
`);
  const executable = path.join(directory, 'herdr');
  await writeFile(executable, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`);
  await chmod(executable, 0o755);
  return {
    executable,
    statePath,
    async tabCount() {
      return JSON.parse(await readFile(statePath, 'utf8')).tabs.length;
    },
    async creations() {
      return (await readFile(logPath, 'utf8')).split('\n').filter(Boolean);
    },
  };
}

// The cloud routes write to a node:http response; these tests only need it not to throw.
function collectResponse() {
  return { writeHead() {}, end() {}, setHeader() {} };
}

async function checkRuntimeProvisioningHelper() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-runtime-lib-'));
  const attempts = path.join(directory, 'attempts');
  const calls = path.join(directory, 'calls');
  await writeFile(attempts, '0');
  const helper = fileURLToPath(new URL('../infra/aws/runtime-lib.sh', import.meta.url));

  const runHelper = (body) => new Promise((resolve) => {
    const child = spawn('sh', ['-c', body], {
      env: { ...process.env, RUNTIME_LIB: helper, ATTEMPTS: attempts, CALLS: calls },
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    child.once('close', (code) => resolve({ code, output }));
  });

  try {
    const ready = await runHelper(`
      set -eu
      . "$RUNTIME_LIB"
      die() { printf '%s\\n' "$1" >&2; exit 7; }
      aws_() { printf 'READY\\n'; }
      sleep() { :; }
      runtime_wait_ready runtime-ready
    `);
    assert.equal(ready.code, 0, `READY should settle provisioning: ${ready.output}`);

    const failed = await runHelper(`
      set -eu
      . "$RUNTIME_LIB"
      die() { printf '%s\\n' "$1" >&2; exit 7; }
      aws_() { case "$*" in *failureReason*) printf 'bad image\\n' ;; *) printf 'CREATE_FAILED\\n' ;; esac; }
      sleep() { :; }
      runtime_wait_ready runtime-failed
    `);
    assert.equal(failed.code, 7, 'a terminal AgentCore status must use the caller\'s failure path');
    assert.match(failed.output, /CREATE_FAILED \(bad image\)/);

    const retried = await runHelper(`
      set -eu
      . "$RUNTIME_LIB"
      die() { printf '%s\\n' "$1" >&2; exit 7; }
      say() { :; }
      warn() { printf '%s\\n' "$1" >&2; }
      run() { "$@"; }
      sleep() { :; }
      METADATA='{"requireMMDSV2":true}'
      aws_() {
        case "$*" in
          *create-agent-runtime*)
            count=$(cat "$ATTEMPTS"); count=$((count + 1)); printf '%s' "$count" > "$ATTEMPTS"
            [ "$count" -gt 1 ] || return 1
            printf 'runtime-retried\\n'
            ;;
          *update-agent-runtime*) printf '%s\\n' "$*" >> "$CALLS" ;;
          *get-agent-runtime*) printf 'READY\\n' ;;
        esac
      }
      runtime_create_with_retry cube_test --agent-runtime-artifact artifact --role-arn role
      runtime_enable_mmdsv2 "$RUNTIME_ID" --agent-runtime-artifact artifact --role-arn role
    `);
    assert.equal(retried.code, 0, `an IAM propagation retry should recover: ${retried.output}`);
    assert.equal(await readFile(attempts, 'utf8'), '2', 'runtime creation should retry once after a propagation failure');
    const update = await readFile(calls, 'utf8');
    assert.match(update, /--agent-runtime-artifact artifact/);
    assert.match(update, /--metadata-configuration \{"requireMMDSV2":true\}/, 'the shared update remains a full replacement with MMDSv2');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkAwsLoginFailStop() {
  const { createShellTransport } = await importTransport();
  const authError = Object.assign(new Error('AWS login required'), { code: 'AWS_LOGIN_REQUIRED' });
  let prepareAttempts = 0;
  const transport = createShellTransport({
    sessionId: 'cube-test-12345678-1234-1234-1234-123456789012',
    scrollback: null,
    mintUrl: async () => { throw authError; },
    ensureWorkspace: async () => {
      prepareAttempts += 1;
      throw authError;
    },
  });
  const closes = await Promise.all(Array.from({ length: 6 }, (_, face) => {
    const socket = transport.openTerminal(face);
    return new Promise((resolve) => socket.addEventListener('close', resolve));
  }));
  assert.equal(prepareAttempts, 1, 'six faces should share one credential-dependent workspace attempt');
  assert.ok(closes.every(({ code }) => code === 1011), 'expired AWS login must be a permanent close, not an automatic retry');
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(prepareAttempts, 1, 'expired AWS login must stay stopped until explicit user action');

  const directory = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-aws-auth-'));
  const bin = path.join(directory, 'bin');
  const awsCalls = path.join(directory, 'aws-calls');
  await mkdir(bin);
  const fakeAws = path.join(bin, 'aws');
  await writeFile(fakeAws, `#!/bin/sh\nprintf x >> "$AWS_CALLS"\nsleep 1\nexit 1\n`);
  await chmod(fakeAws, 0o755);

  const env = {
    ...process.env,
    HOME: directory,
    PATH: `${bin}:${process.env.PATH}`,
    AWS_CALLS: awsCalls,
    AWS_CONFIG_FILE: path.join(directory, 'config'),
    AWS_SHARED_CREDENTIALS_FILE: path.join(directory, 'credentials'),
    AWS_EC2_METADATA_DISABLED: 'true',
  };
  for (const key of [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'AWS_PROFILE',
    'AWS_LOGIN_CACHE_DIRECTORY',
    'AWS_WEB_IDENTITY_TOKEN_FILE',
    'AWS_ROLE_ARN',
    'AWS_CONTAINER_CREDENTIALS_FULL_URI',
    'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
  ]) delete env[key];

  // The gateway with a runtime ARN is the one minter a machine runs: `npm start`.
  const port = await unusedPort();
  const pairingCode = newToken();
  Object.assign(env, {
    PORT: String(port),
    CODING_CUBE_OPEN: '0',
    CODING_CUBE_TOKEN: pairingCode,
    CODING_CUBE_STATE_DIR: path.join(directory, 'state'),
    CUBE_RUNTIME_ARN: 'arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/test',
  });
  delete env.CUBE_AWS_PROFILE;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server/index.js', import.meta.url))], { env });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', resolve));

  try {
    await waitUntil(() => output.includes('cloud   :'), 5000);
    assert.equal(child.exitCode, null, `minter should stay up without credentials:\n${output}`);
    const sessionId = 'cube-test-12345678-1234-1234-1234-123456789012';
    const replies = await Promise.all(Array.from({ length: 6 }, async (_, face) => {
      const response = await fetch(`http://127.0.0.1:${port}/mint?face=${face}&sessionId=${sessionId}`, { headers: { 'X-Cube-Token': pairingCode } });
      return { status: response.status, body: await response.json() };
    }));
    assert.ok(replies.every(({ status, body }) => status === 503 && body.code === 'AWS_LOGIN_REQUIRED'), 'all concurrent faces should receive an explicit AWS login stop signal');
    assert.equal(await readFile(awsCalls, 'utf8').catch(() => ''), '', 'credential failure must never spawn the AWS CLI');
    assert.equal(child.exitCode, null, 'credential failure should not kill the minter needed for manual recovery');
  } finally {
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function checkRenamedBrowserStore() {
  const data = new Map();
  let writes = 0;
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      writes += 1;
      data.set(key, value);
    },
    removeItem: (key) => data.delete(key),
  };
  const legacyKey = `${['cmux', '3d'].join('')}.hosts.v1`;
  data.set(legacyKey, JSON.stringify({
    version: 1,
    activeOrigin: 'https://saved.example',
    hosts: { 'https://saved.example': { origin: 'https://saved.example', name: 'Saved', token: 'secret' } },
  }));
  const previous = Object.fromEntries(['location', 'localStorage', 'sessionStorage', 'history'].map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, {
    location: { origin: 'https://codingcube.codyh.xyz', protocol: 'https:', hash: '', pathname: '/', search: '' },
    localStorage: storage,
    sessionStorage: storage,
    history: { replaceState() {} },
  });
  try {
    const connection = await import(`../public/app/connection.js?rename-test=${Date.now()}`);
    assert.equal(connection.activeHost().token, 'secret', 'the product rename must preserve paired computers');
    assert.equal(data.has(legacyKey), false, 'the old browser key should be removed after migration');
    const beforeConnected = writes;
    connection.markConnected();
    assert.equal(writes, beforeConnected + 1, 'markConnected should persist the active host and timestamp in one write');
    assert.ok(data.has('coding-cube.hosts.v1'), 'the renamed browser key should be written');

    // A browser that used the Tailscale box, then the cloud back when it was called
    // "Cloud (AgentCore)". Both are stale identities that must not outlive an update.
    data.set('coding-cube.hosts.v1', JSON.stringify({
      version: 1,
      activeOrigin: 'https://cloud-agent.tail47c266.ts.net',
      hosts: {
        'https://cloud-agent.tail47c266.ts.net': { origin: 'https://cloud-agent.tail47c266.ts.net', name: 'Cloud Agent', token: '', builtIn: true },
        'http://127.0.0.1:8787': { origin: 'http://127.0.0.1:8787', name: 'Cloud (AgentCore)', token: '', kind: 'agentcore', builtIn: true },
        'http://127.0.0.1:8064': { origin: 'http://127.0.0.1:8064', name: 'This computer', token: 'kept', builtIn: true },
        'https://mymac.tailnet.ts.net': { origin: 'https://mymac.tailnet.ts.net', name: 'mymac', token: 'mine' },
      },
    }));
    const migrated = await import(`../public/app/connection.js?retired-test=${Date.now()}`);
    const names = migrated.listHosts().map((host) => host.name);
    assert.equal(names.includes('Cloud Agent'), false, 'a built-in retired by an update must not linger as a second cloud');
    assert.equal(names.filter((name) => /cloud/i.test(name)).length, 1, 'there should be exactly one cloud');
    assert.ok(!names.some((name) => /agentcore/i.test(name)), 'the runtime AgentCore is an implementation detail and must never reach the UI');
    assert.ok(names.includes('mymac'), 'a computer the user paired themselves must survive');
    assert.equal(migrated.listHosts().find((host) => host.origin === 'http://127.0.0.1:8064')?.token, 'kept', 'a stale name must not cost the user their pairing code');
    assert.notEqual(migrated.activeHost().origin, 'https://cloud-agent.tail47c266.ts.net', 'the active host must move off a retired built-in');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
}

async function checkGatewayOnly() {
  const runtime = createRuntime({ host: '127.0.0.1', port: 0, gatewayOnly: true });
  try {
    const { host, port } = await runtime.start();
    assert.equal((await fetch(`http://${host}:${port}/health`)).status, 200, 'the terminal gateway should keep its health route');
    assert.equal((await fetch(`http://${host}:${port}/`)).status, 404, 'the terminal gateway must not serve another copy of the hosted cube');
  } finally {
    await runtime.stop();
  }
}

async function checkHerdrStateEndpoint() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'coding-cube-herdr-'));
  const executable = path.join(directory, 'herdr');
  const statePath = path.join(directory, 'state.json');
  const socketPath = path.join(directory, 'herdr.sock');
  const snapshot = {
    workspaces: [{ workspace_id: 'w9', label: 'Coding Cube' }],
    tabs: Array.from({ length: 6 }, (_, face) => ({
      tab_id: `w9:t${face + 1}`,
      workspace_id: 'w9',
      label: `Face ${face + 1}`,
      number: face + 1,
      agent_status: 'unknown',
    })),
    panes: [
      ...Array.from({ length: 6 }, (_, face) => ({
        pane_id: `w9:p${face + 1}`,
        tab_id: `w9:t${face + 1}`,
        workspace_id: 'w9',
        terminal_id: `term-${face}`,
        agent_status: 'unknown',
      })),
      // A tab somebody opened from a window, outside the cube's workspace.
      { pane_id: 'w3:p1', tab_id: 'w3:t1', workspace_id: 'w3', terminal_id: 'term-elsewhere', agent_status: 'working' },
    ],
    layouts: Array.from({ length: 6 }, (_, face) => ({
      tab_id: `w9:t${face + 1}`,
      workspace_id: 'w9',
      focused_pane_id: `w9:p${face + 1}`,
    })),
    agents: [],
  };
  const clients = new Set();
  const eventServer = net.createServer((socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('data', (raw) => {
      const request = JSON.parse(String(raw).trim());
      assert.equal(request.method, 'events.subscribe');
      assert.ok(request.params.subscriptions.some(({ type }) => type === 'tab.renamed'));
      // Every pane in the session, not just the Face tabs: a window can open an agent
      // anywhere, and /ping must hear it.
      assert.equal(request.params.subscriptions.filter(({ type }) => type === 'pane.agent_status_changed').length, snapshot.panes.length);
      socket.write(`${JSON.stringify({ id: request.id, result: { type: 'subscription_started' } })}\n`);
    });
  });
  await new Promise((resolve, reject) => {
    eventServer.once('error', reject);
    eventServer.listen(socketPath, resolve);
  });

  const previousSocket = process.env.CODING_CUBE_TEST_HERDR_SOCKET;
  const previousState = process.env.CODING_CUBE_TEST_HERDR_STATE;
  process.env.CODING_CUBE_TEST_HERDR_SOCKET = socketPath;
  process.env.CODING_CUBE_TEST_HERDR_STATE = statePath;
  let runtime;

  try {
    await writeFile(statePath, JSON.stringify({ result: { snapshot } }));
    // Answers keys the way a real client does, and echoes whatever it was sent up to Enter.
    const windowPath = path.join(directory, 'window.mjs');
    await writeFile(windowPath, `
import { appendFileSync, existsSync, rmSync } from 'node:fs';
rmSync(process.env.CODING_CUBE_TEST_HERDR_STATE + '.stopped', { force: true });
process.stdin.setRawMode(true);
process.stdout.write('window:' + (process.env.HERDR_ENV ?? 'clean') + '\\x1b[?1049h\\x1b[?2026h');
process.stdout.on('resize', () => process.stdout.write('\\x1b[?2004h\\x1b[?2026hpaint:' + process.stdout.rows + ' ' + process.stdout.columns + '\\n\\x1b[?2026l'));
process.on('SIGHUP', () => { process.stdout.write('bye '.repeat(100000)); process.exit(0); });
const flood = () => process.stdout.write('flood '.repeat(10000), () => setImmediate(flood));
let line = '';
// Until Herdr takes the prefix, what is typed goes to the program in the tab it opened on.
const late = existsSync(process.env.CODING_CUBE_TEST_HERDR_STATE + '.late');
let program = late || existsSync(process.env.CODING_CUBE_TEST_HERDR_STATE + '.deaf');
if (program) setTimeout(() => {
  const { columns, rows } = process.stdout;
  const at = (row, text) => '\\x1b[' + row + ';9H' + text;
  process.stdout.write('\\x1b[?2004h\\x1b[?2026h\\x1b[1;1H' + ' '.repeat(columns) + '\\x1b[' + rows + ';1H' + ' '.repeat(columns)
    + at(7, '┌' + '─'.repeat(columns - 18) + '┐') + at(rows - 6, '└' + '─'.repeat(columns - 18) + '┘') + '\\x1b[?2026l');
}, 100);
process.stdin.on('data', (data) => {
  if (program) {
    appendFileSync(process.env.CODING_CUBE_TEST_HERDR_STATE + '.program', data);
    if (late && String(data) === '\\x02') setTimeout(() => { program = false; line = '\\x02'; process.stdout.write('\\x1b[>31u'); }, 1500);
    return;
  }
  for (const key of String(data)) {
    if (key === '\\r') {
      if (line.startsWith('\\x02')) process.stdout.write('\\x1b[2;5H$ another tab');
      process.stdout.write('echo:' + line.replace('\\x02', '^B') + ':size:' + process.stdout.rows + ' ' + process.stdout.columns + '\\n');
      if (line === 'flood') flood();
      if (line === 'leave') { process.stdout.write('flood '.repeat(3000000)); process.exit(0); }
      line = '';
      continue;
    }
    line += key;
    if (line === '\\x02') process.stdout.write('\\x1b[>31u');
    if (line === '\\x02g' && process.stdout.rows > 10 && !existsSync(process.env.CODING_CUBE_TEST_HERDR_STATE + '.rebound')) process.stdout.write('\\x1b[2;5H Go to ─');
  }
});
`);
    await writeFile(executable, `#!/bin/sh
if [ "$1:$2:$3:$4" = "--session:default:status:server" ]; then
  printf 'status: running\\nsocket: %s\\n' "$CODING_CUBE_TEST_HERDR_SOCKET"
elif [ "$1:$2:$3:$4" = "--session:default:api:snapshot" ]; then
  if [ -e "$CODING_CUBE_TEST_HERDR_STATE.slow" ]; then sleep 0.7; fi
  if [ -e "$CODING_CUBE_TEST_HERDR_STATE.stopped" ]; then echo '{"error":{"code":"server_not_running"}}' >&2; exit 1; fi
  cat "$CODING_CUBE_TEST_HERDR_STATE"
elif [ "$#" = 2 ] && [ "$1:$2" = "--session:default" ]; then
  exec ${JSON.stringify(process.execPath)} ${JSON.stringify(windowPath)}
else
  exit 2
fi
`);
    await chmod(executable, 0o755);
    runtime = createRuntime({ host: '127.0.0.1', port: 0, herdr: executable });
    const { host, port } = await runtime.start();
    const httpBase = `http://${host}:${port}`;
    const wsBase = `ws://${host}:${port}`;
    const face = await openPty(wsBase, 2, 0);
    // A whole herdr client, with no herdr pane context leaking in from whatever spawned
    // the gateway — herdr refuses to start nested.
    // What is typed before the window is on its tab waits, and then arrives whole.
    face.input('too ');
    await face.waitFor('window:clean');
    face.input('soon\r');
    // Once it has drawn, it types its own way home: prefix, Go to, search, Enter.
    await face.waitFor('echo:^Bg/w9:p3:size:24 80');
    // Its size goes down a row and back, and only the answer to that says it has arrived.
    await face.waitFor('paint:23 80');
    await face.waitFor('echo:too soon:');
    await face.waitFor('paint:24 80');
    face.input('cube-probe\r');
    await face.waitFor('echo:cube-probe:size:24 80');
    // A second device is put in the alternate screen with autowrap off, which Herdr says only
    // as it starts, and is not sent the paints it missed: its resize makes Herdr redraw.
    const second = await openPty(wsBase, 2, 0);
    await second.waitFor('\x1b[?1049h\x1b[?7l');
    second.input('from-second\r');
    await second.waitFor('echo:from-second');
    await face.waitFor('echo:from-second');
    assert.doesNotMatch(second.buffer, /window:clean|cube-probe/, 'a Herdr face keeps no history to replay');
    second.close();
    face.close();

    // Herdr redraws only when its size changes. A device that joins while the gateway is
    // still asking Herdr about its tabs, and says its size just once, must be drawn for
    // anyway, and must not lose what was typed in the meantime.
    const first = await openPty(wsBase, 3, 0);
    await first.waitFor('paint:24 80');
    await writeFile(`${statePath}.slow`, '');
    runtime.terminalGrid.preparedAt = 0;
    const joiner = await openPty(wsBase, 3, 0);
    joiner.input('early\r');
    await joiner.waitFor('paint:23 80');
    await joiner.waitFor('paint:24 80');
    await joiner.waitFor('echo:early');
    await rm(`${statePath}.slow`);
    joiner.close();
    first.close();

    // A phone turned round while the window finds its tab: a new size moves the picker, so it
    // waits too.
    const turned = await openPty(wsBase, 4, 0);
    await waitUntil(() => runtime.terminalGrid.sessions.get('4.0')?.steer.busy);
    turned.input(sizeFrame(70, 20));
    await turned.waitFor('echo:^Bg/w9:p5:size:24 80');
    await turned.waitFor('paint:20 70');
    turned.close();
    // The page asks for a row less and back just after it opens. When only the first of those
    // is in time, the window is already a row smaller than its device, and has to be made
    // smaller still before Herdr has anything to answer.
    const nudged = await openPty(wsBase, 4, 0);
    nudged.input(sizeFrame(80, 23));
    await waitUntil(() => runtime.terminalGrid.sessions.get('4.0')?.steer.busy);
    nudged.input(sizeFrame(80, 24));
    nudged.input('nudged\r');
    await nudged.waitFor('echo:^Bg/w9:p5:size:23 80');
    await nudged.waitFor('paint:22 80');
    await nudged.waitFor('echo:nudged:');
    await nudged.waitFor('paint:24 80');
    nudged.close();

    // A phone on its side is too short for the picker, so the window is taller until it is
    // on its tab.
    const short = await openPty(wsBase, 5, 0);
    short.input(sizeFrame(28, 10));
    short.input('on my side\r');
    await short.waitFor('echo:^Bg/w9:p6:size:12 28');
    await short.waitFor('echo:on my side:');
    await short.waitFor('paint:10 28');
    short.close();

    await checkEarlyFlood(wsBase, runtime.terminalGrid, statePath);
    await checkClosedWindows(wsBase, runtime.terminalGrid);
    await checkLostWindows(wsBase, statePath);
    await checkBoxedProgram(wsBase, statePath);
    await checkCloudWindow(executable);

    // The startup window's half: the tabs on offer, and a face opened on one of them.
    // Somebody may have stopped Herdr on purpose. Looking does not start it; a face does.
    await writeFile(`${statePath}.stopped`, '');
    assert.deepEqual(await (await fetch(`${httpBase}/api/herdr/tabs`)).json(), { tabs: [] }, 'a stopped Herdr has no tabs');
    await stat(`${statePath}.stopped`);
    const starter = await openPty(wsBase, 2, 0);
    await starter.waitFor('echo:^Bg/w9:p3:');
    starter.close();
    const offered = (await (await fetch(`${httpBase}/api/herdr/tabs`)).json()).tabs;
    assert.equal(offered.length, 6, 'the page is offered the tabs of the session');
    const chosen = await openPty(wsBase, 0, 0, '&tab=w9%3At5');
    await chosen.waitFor('echo:^Bg/w9:p5:size:24 80');
    chosen.close();
    const plain = await openPty(wsBase, 0, 0, '&tab=shell');
    plain.input('echo "plain:$((40 + 2))"\r');
    await plain.waitFor('plain:42');
    // It cannot redraw itself, Herdr host or not, so a second device is shown its history.
    const plainToo = await openPty(wsBase, 0, 0, '&tab=shell');
    await plainToo.waitFor('plain:42');
    plainToo.close();
    assert.doesNotMatch(plain.buffer, /window:/, 'a plain shell never opens a Herdr window');
    plain.close();

    const seen = [];
    const stop = await watchHerdrState(executable, () => {}, () => {}, (message) => seen.push(message.event));
    assert.equal(clients.size, 1, 'the cube should watch one canonical HerdR session');
    clients.values().next().value.write('{"event":"pane_created","data":{}}\n');
    await waitUntil(() => seen.length === 1);
    assert.deepEqual(seen, ['pane_created'], 'a pane opened from a window reaches the caller, which widens the scope');
    stop();

    assert.equal(
      selectCubeFaces({
        result: {
          snapshot: {
            ...snapshot,
            tabs: [...snapshot.tabs, { tab_id: 'w9:notes', workspace_id: 'w9', label: 'Notes' }],
          },
        },
      }).length,
      6,
      'unrelated tabs should not prevent the six named cube faces from attaching',
    );
    assert.deepEqual(
      cubeSetupPlan({ result: { snapshot: { workspaces: [], tabs: [] } } }),
      { workspaceId: null, renameTabId: null, createFaces: [1, 2, 3, 4, 5, 6] },
      'a missing cube workspace should be provisioned instead of requiring setup instructions',
    );
    assert.deepEqual(
      cubeSetupPlan({
        result: {
          snapshot: {
            workspaces: [{ workspace_id: 'fresh', label: 'Coding Cube' }],
            tabs: [{ tab_id: 'fresh:t1', workspace_id: 'fresh', label: '1' }],
          },
        },
      }),
      { workspaceId: 'fresh', renameTabId: 'fresh:t1', createFaces: [1, 2, 3, 4, 5, 6] },
      'a pristine Herdr workspace should reuse its first tab rather than leave junk behind',
    );
    assert.throws(
      () => selectCubeFaces({ result: { snapshot: { ...snapshot, workspaces: [] } } }),
      /expected exactly one HerdR workspace/,
      'missing identity must fail closed instead of creating replacement sessions',
    );
  } finally {
    await runtime?.stop();
    for (const socket of clients) socket.destroy();
    await new Promise((resolve) => eventServer.close(resolve));
    if (previousSocket === undefined) delete process.env.CODING_CUBE_TEST_HERDR_SOCKET;
    else process.env.CODING_CUBE_TEST_HERDR_SOCKET = previousSocket;
    if (previousState === undefined) delete process.env.CODING_CUBE_TEST_HERDR_STATE;
    else process.env.CODING_CUBE_TEST_HERDR_STATE = previousState;
    await rm(directory, { recursive: true, force: true });
  }
}

function checkTwoInputSpace() {
  const previousDocument = globalThis.document;
  const previousMatchMedia = globalThis.matchMedia;
  const previousWindow = globalThis.window;
  const listeners = new Map();
  const classes = classList();
  const panelClasses = classList();
  const panel = {
    dataset: { face: '0' },
    classList: panelClasses,
    addEventListener() {},
  };
  const terminal = {};
  const target = {
    closest(selector) {
      if (selector === '.terminal-surface') return terminal;
      if (selector === '.panel') return panel;
      if (selector === '.panel.is-focused .terminal-surface') return panelClasses.contains('is-focused') ? terminal : null;
      return null;
    },
  };
  const linkTarget = {
    closest(selector) {
      return selector === 'a, button, input, select, textarea' ? {} : null;
    },
  };
  let pointerCaptures = 0;
  let releases = 0;
  globalThis.document = {
    hidden: false,
    hasFocus: () => true,
    body: { classList: classes },
    addEventListener() {},
  };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.window = { addEventListener() {} };

  try {
    const space = new SpaceController({
      viewport: {
        addEventListener(type, listener) { listeners.set(type, listener); },
        setPointerCapture() { pointerCaptures += 1; },
      },
      rig: {
        classList: classes,
        querySelectorAll: () => [panel],
        style: { setProperty() {}, transition: '' },
      },
      onRelease() { releases += 1; },
    });
    space.bind();
    space.setZeroGravity(false);
    const initialY = space.rotation.y;
    const initialZoom = space.zoom;

    assert.equal(space.dragInput({ type: 'start', id: 'hand-left', x: 0, y: 0, time: 0 }), true);
    assert.equal(space.dragInput({ type: 'start', id: 'hand-right', x: 100, y: 0, time: 10 }), true);
    space.dragInput({ type: 'move', id: 'hand-right', x: 120, y: 0, time: 20 });
    assert.ok(Math.abs(space.zoom - initialZoom * 1.2) < 1e-12, 'two-hand span should scale the existing zoom');
    assert.ok(Math.abs(space.rotation.y - initialY - 2.8) < 1e-12, 'two-hand midpoint should use the existing orbit math');

    space.dragInput({ type: 'end', id: 'hand-left', time: 30 });
    assert.equal(space.drag.id, 'hand-right', 'the remaining hand should continue without a jump');
    space.dragInput({ type: 'move', id: 'hand-right', x: 130, y: 0, time: 40 });
    assert.ok(Math.abs(space.rotation.y - initialY - 5.6) < 1e-12, 'one-hand orbit should resume after rebaselining');
    space.dragInput({ type: 'end', id: 'hand-right', time: 50 });
    assert.equal(space.drag, null);

    for (const [tilt, turned, what] of [[195, -2.8, 'upside down, a drag should still pull the side facing you along'], [-96, 2.8, 'dragging away from the Crown should follow the hand'], [270, 2.8, 'a cap should turn the same way whichever way round it was reached']]) {
      space.rotation = { x: tilt, y: 0 };
      space.dragInput({ type: 'start', id: 'hand-left', x: 0, y: 0, time: 60 });
      space.dragInput({ type: 'move', id: 'hand-left', x: 10, y: 0, time: 62 });
      assert.ok(Math.abs(space.rotation.y - turned) < 1e-12 && Math.sign(space.drag.velocity.y) === Math.sign(turned), what);
      space.dragInput({ type: 'cancel', id: 'hand-left', time: 64 });
    }

    space.rotation = { x: -8, y: 700 };
    space.focus(2);
    assert.equal(space.rotation.y, 630, 'focusing after free spin should turn the short way, to the nearest equivalent view');
    space.rotation = { x: -8, y: 0 };
    space.focus(3);
    assert.equal(space.rotation.y, 90, 'one swipe should animate one step, not most of a turn');

    space.focus(0);
    panelClasses.remove('is-focused');
    const focusedZoom = space.zoom;
    assert.equal(focusedZoom, 1.08, 'focusing should reset oversized cube zoom so the terminal fits the viewport');
    space.leave();
    assert.deepEqual([space.focused, space.rotation.x], [null, -22], 'leaving a face should step back until its neighbours show');
    assert.ok(space.zoom < 1, 'and stand where the whole cube fits');
    releases = 0;
    space.focus(0);
    panelClasses.remove('is-focused');
    let prevented = false;
    listeners.get('wheel')({ target, deltaY: 100, preventDefault() { prevented = true; } });
    assert.equal(space.zoom, focusedZoom, 'focused terminal state should own wheel input even when its DOM class is stale');
    assert.equal(prevented, false, 'focused wheel input should remain available to the terminal');

    listeners.get('pointerdown')({ target, pointerId: 1, clientX: 20, clientY: 20, timeStamp: 60 });
    assert.equal(space.drag, null, 'focused terminal state should own pointer input even when its DOM class is stale');
    assert.equal(pointerCaptures, 0, 'terminal pointer input should not be captured by the cube');

    listeners.get('pointerdown')({ target: linkTarget, pointerId: 2, clientX: 20, clientY: 20, timeStamp: 64 });
    assert.equal(pointerCaptures, 0, 'links inside the viewport should retain native click behavior');

    // Terminals are live whether or not a computer is attached, so a drag inside
    // a focused one selects text and never rotates the cube.
    classes.add('is-unpaired');
    listeners.get('pointerdown')({ target, pointerId: 2, clientX: 20, clientY: 20, timeStamp: 65 });
    assert.equal(pointerCaptures, 0, 'dragging inside a focused terminal should select text, not orbit');
    classes.remove('is-unpaired');

    space.dragInput({ type: 'start', id: 'hand-left', x: 0, y: 0, time: 70 });
    space.dragInput({ type: 'move', id: 'hand-left', x: 10, y: 0, time: 80 });
    assert.equal(space.focused, null, 'orbiting should release terminal focus');
    assert.equal(releases, 1, 'orbiting should use the shared focus release transition');
    space.dragInput({ type: 'cancel', id: 'hand-left', time: 90 });

    listeners.get('wheel')({ target, deltaY: 100, preventDefault() { prevented = true; } });
    assert.ok(space.zoom < focusedZoom, 'unfocused wheel input should still control cube depth');
    assert.equal(prevented, true, 'cube depth input should prevent page scrolling');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    if (previousMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = previousMatchMedia;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

function classList() {
  const classes = new Set();
  return {
    add: (...names) => names.forEach((name) => classes.add(name)),
    remove: (...names) => names.forEach((name) => classes.delete(name)),
    contains: (name) => classes.has(name),
    toggle(name, force) {
      if (force === undefined ? !classes.has(name) : force) classes.add(name);
      else classes.delete(name);
    },
  };
}

// A swipe: an open hand seen, then the motion centroid travelling `travel` of the frame
// along one axis over `ms`, sampled at the camera's 30 fps.
function stroke(gate, start, { dx = 0, dy = 0, ms = 300, mass = 0.05, open = true } = {}) {
  if (open) gate.hand(start, true);
  const fired = [];
  for (let t = 0; t <= ms; t += 33) {
    const f = t / ms;
    const direction = gate.motion(start + t, { mass, x: 0.5 - dx / 2 + dx * f, y: 0.5 - dy / 2 + dy * f });
    if (direction) fired.push(direction);
  }
  return fired;
}

function checkSwipeGate() {
  assert.deepEqual(stroke(new SwipeGate(), 0, { dx: 0.5, open: false }), [], 'motion without a raised open hand must never move the cube');
  for (const [move, expected] of [[{ dx: 0.5 }, 'right'], [{ dx: -0.5 }, 'left'], [{ dy: 0.5 }, 'down'], [{ dy: -0.5 }, 'up']]) {
    assert.deepEqual(stroke(new SwipeGate(), 0, move), [expected], `a ${expected} swipe should fire exactly once`);
  }
  assert.deepEqual(stroke(new SwipeGate(), 0, { dx: 0.5, dy: 0.4 }), [], 'a diagonal stroke picks no page');
  assert.deepEqual(stroke(new SwipeGate(), 0, { dx: 0.5, ms: 1200 }), [], 'a slow drift is not a swipe');
  assert.deepEqual(stroke(new SwipeGate(), 0, { dx: 0.5, mass: 0.6 }), [], 'the whole frame moving is the person or the camera, not a hand');
  assert.deepEqual(stroke(new SwipeGate(), 0, { dx: 0.15 }), [], 'a short twitch is not a swipe');

  const returning = new SwipeGate();
  assert.deepEqual(stroke(returning, 0, { dx: 0.5 }), ['right']);
  assert.deepEqual(stroke(returning, 350, { dx: -0.5 }), [], 'the hand coming back from a swipe is not a swipe back');
  assert.deepEqual(stroke(returning, 1200, { dx: -0.5 }), ['left'], 'a deliberate swipe back after a beat should fire');

  const repeated = new SwipeGate();
  assert.deepEqual(stroke(repeated, 0, { dx: 0.5 }), ['right']);
  assert.deepEqual(stroke(repeated, 300, { dx: 0.5, ms: 150 }), [], 'one stroke must not fire twice');
  assert.deepEqual(stroke(repeated, 900, { dx: 0.5 }), ['right'], 'swiping on keeps paging');

  const armed = new SwipeGate();
  armed.hand(0, true);
  assert.equal(armed.ready(600), true, 'a blurred hand mid-stroke should stay armed briefly');
  assert.equal(armed.ready(601), false, 'lowering the hand disarms');
  assert.deepEqual(stroke(armed, 500, { dx: 0.5, ms: 90, open: false }), ['right'], 'a swipe that starts right after the hand was seen should land');
}

// What is drawn around the cube is worked out here and the cube itself by the stylesheet, so
// the numbers have to describe one and the same solid at every face count.
function checkSolid(perspective) {
  assert.equal(perspective, DEPTH, 'the lines and the cube should be seen from the same distance');
  for (const count of [6, 7, 10]) {
    setFaceCount(count);
    for (const facet of buildFacets(count)) {
      const shape = solid({ cube: 500, rx: facet.view.x, ry: facet.view.y, scale: 1 });
      const seen = shape.faces.filter((face) => face.seen).map((face) => face.face);
      assert.ok(seen.includes(facet.face), `${facet.name} should be seen square on at ${count} faces`);
      if (count === 6) assert.deepEqual(seen, [facet.face], `square on, ${facet.name} should be all there is to see of a cube`);
    }
    const shape = solid({ cube: 500, rx: -22, ry: 34, scale: 1 });
    assert.equal(shape.edges.length, 3 * (count - 2), 'every edge of the prism is listed once');
    for (const face of shape.faces) {
      for (const corner of face.corners) {
        const out = corner.reduce((sum, value, axis) => sum + value * face.normal[axis], 0);
        assert.ok(Math.abs(out - face.distance) < 1e-6, 'a face should be flat, and as far out as it says');
      }
    }
  }
  setFaceCount(6);
}

function checkSwipeNeighbours() {
  for (const count of [6, 7, 10]) {
    const facets = buildFacets(count);
    const sides = facets.filter((facet) => !facet.cap).sort((a, b) => a.ring - b.ring);
    const places = new Map(facets.map((facet) => [netArea(facet, sides.length), facet.face]));
    assert.equal(places.size, count, `every face should have its own square on the map at ${count} faces`);
    assert.deepEqual([places.get('1 / 2'), places.get('2 / 2'), places.get('3 / 2')], [4, 0, 5], 'the caps fold out above and below the front');
    for (const facet of facets) {
      assert.equal(frontFace(facet.view, facets), facet.face, `looking at ${facet.name} should put it in front at ${count} faces`);
    }
    for (const [index, side] of sides.entries()) {
      const next = sides[(index + 1) % sides.length];
      const previous = sides[(index - 1 + sides.length) % sides.length];
      assert.equal(neighbourFace(side.face, 'left', side.face, facets), next.face, 'a left swipe brings in the face on the right');
      assert.equal(neighbourFace(side.face, 'right', side.face, facets), previous.face, 'a right swipe brings in the face on the left');
      // The face brought in by a left swipe must sit to the right of the one in front.
      const rightward = rotatedX(next, side.view);
      assert.ok(rightward > 0.5, `${next.name} should be on the right while looking at ${side.name}`);
      assert.equal(neighbourFace(side.face, 'down', side.face, facets), 4, 'a swipe down pulls the Crown in from above');
      assert.equal(neighbourFace(side.face, 'up', side.face, facets), 5, 'a swipe up brings the Keel in from below');
    }
    const port = sides.at(-1).face;
    assert.equal(neighbourFace(4, 'up', port, facets), port, 'swiping back off the Crown returns to the side it was entered from');
    assert.equal(neighbourFace(5, 'down', port, facets), port, 'swiping back off the Keel returns to the side it was entered from');
    assert.equal(neighbourFace(4, 'down', port, facets), null, 'there is nothing above the Crown');
    assert.equal(neighbourFace(4, 'left', port, facets), sides[0].face, 'a sideways swipe on a cap moves on round the ring');
  }
}

// World x of a facet's normal under the rig's rotateX(rx) rotateY(ry): >0 is screen right.
function rotatedX(facet, rotation) {
  const a = (facet.angle * Math.PI) / 180;
  const ry = (rotation.y * Math.PI) / 180;
  return Math.cos(ry) * Math.sin(a) + Math.sin(ry) * Math.cos(a);
}

// fetch() will not let us forge a Host header, and forging one is exactly how a
// DNS-rebinding attack reaches a loopback server.
function rawRequest(host, port, headers, path) {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join('\r\n');
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host, () => socket.write(`GET ${path} HTTP/1.1\r\n${lines}\r\nConnection: close\r\n\r\n`));
    let response = '';
    socket.setTimeout(4000, () => socket.destroy());
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('close', () => resolve(response));
    socket.on('error', reject);
  });
}

// A replay is the newest output, whole: bounded, and never starting partway through an
// escape sequence, whose other half would be printed at the second device as text.
function checkTerminalHistory() {
  const kinds = {
    colour: '\x1b[38;5;196m',
    title: `\x1b]0;${'t'.repeat(120)}\x07`,
    link: `\x1b]8;;https://example.com/${'u'.repeat(90)}\x1b\\`,
    image: `\x1bPq${'#0~\n'.repeat(60)}\x1b\\`,
    charset: '\x1b(B',
  };
  for (const [kind, sequence] of Object.entries(kinds)) {
    const unit = `${sequence}é😀`;
    // Chunks of a prime length walk the cut across every offset in the sequence.
    for (const size of [997, 1021]) {
      const history = new TerminalHistory();
      const stream = unit.repeat(Math.ceil((HISTORY_LIMIT * 1.3) / unit.length));
      for (let at = 0; at < stream.length; at += size) history.push(stream.slice(at, at + size));
      const replay = String(history);
      assert.ok(stream.endsWith(replay), `${kind}: a replay is the end of what was printed`);
      assert.ok(replay.length > HISTORY_LIMIT * 0.85 && replay.length <= HISTORY_LIMIT + 64 * 1024, `${kind}: history is bounded, kept ${replay.length}`);
      const into = (stream.length - replay.length) % unit.length;
      assert.ok(into === 0 || into >= sequence.length, `${kind}: a replay started ${into} characters into a sequence`);
    }
  }
  const stuck = new TerminalHistory();
  stuck.push('\x1b]');
  for (let index = 0; index < 3000; index += 1) stuck.push('y'.repeat(1000));
  assert.ok(String(stuck).length <= HISTORY_LIMIT + 64 * 1024, 'a sequence that never ends must not grow the history');
}

function rejectsWebSocketOrigin(wsBase) {
  const ws = new WebSocket(`${wsBase}/ws/pty?face=0&slot=0`, { headers: { origin: 'https://evil.example' } });
  return new Promise((resolve, reject) => {
    ws.once('error', reject);
    ws.once('unexpected-response', (_request, response) => {
      assert.equal(response.statusCode, 403, 'unconfigured sites must not open local terminals');
      response.resume();
      resolve();
    });
  });
}

function openPty(wsBase, face, slot, query = '') {
  const ws = new WebSocket(`${wsBase}/ws/pty?face=${face}&slot=${slot}${query}`);
  let buffer = '';
  const waiters = new Set();

  ws.on('message', (raw, isBinary) => {
    buffer += isBinary ? '\nERROR:binary PTY output\n' : String(raw);
    for (const waiter of [...waiters]) waiter();
  });

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`timeout opening face ${face} slot ${slot}`)), 4000);
    ws.once('error', reject);
    ws.once('open', () => {
      clearTimeout(timeout);
      ws.send(sizeFrame(80, 24));
      resolve({
        get buffer() {
          return buffer;
        },
        input(data) {
          ws.send(data);
        },
        waitFor(needle, ms = 5000) {
          return waitForNeedle({ get buffer() { return buffer; }, waiters }, needle, ms);
        },
        close() {
          ws.close();
        },
      });
    });
  });
}

function openPtyHandles() {
  const files = execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(process.pid)], { encoding: 'utf8' });
  return files.split('\n').filter((line) => line.includes('/dev/ptmx')).length;
}

function sizeFrame(cols, rows) {
  const frame = Buffer.allocUnsafe(8);
  frame.write('CUBE', 0, 'ascii');
  frame.writeUInt16BE(cols, 4);
  frame.writeUInt16BE(rows, 6);
  return frame;
}

// Two devices on one face, one of which stops reading, as a locked phone does. It must not
// hold the other up, fill the gateway's memory or be disconnected: it is shown the face
// again once it is reading.
async function checkStalledDevice(wsBase, grid) {
  const open = async () => {
    const ws = new WebSocket(`${wsBase}/ws/pty?face=6&slot=0`);
    const device = { ws, tail: '', reset: false, closed: false };
    ws.on('close', () => { device.closed = true; });
    ws.on('message', (raw) => {
      const text = String(raw);
      if (text.startsWith('\x1bc')) device.reset = true;
      device.tail = (device.tail + text).slice(-200);
    });
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    return device;
  };
  const stalled = await open();
  await waitUntil(() => grid.sessions.has('6.0'));
  const reading = await open();
  const session = grid.sessions.get('6.0');
  await waitUntil(() => session.clients.size === 2);
  const waiting = () => Math.max(...[...session.clients].map((client) => client.bufferedAmount));

  stalled.ws.pause();
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, waiting()); }, 5);
  reading.ws.send("yes 0123456789012345678901234567890123456789 | head -c 30000000; echo flood-'over'\r");
  await waitUntil(() => reading.tail.includes('flood-over'), 20_000);
  clearInterval(watch);
  assert.ok(reading.tail.includes('flood-over'), 'a device that stopped reading must not freeze the other one');
  assert.ok(most < 6 * 1024 * 1024, `the gateway holds a bounded amount for a stalled device, held ${most}`);

  stalled.ws.resume();
  await waitUntil(() => stalled.tail.includes('flood-over'));
  assert.ok(stalled.reset && stalled.tail.includes('flood-over'), 'a device that caught up is shown the face afresh');
  assert.equal(stalled.closed, false, 'falling behind must not disconnect a device');

  // On its own it holds the program back instead, and misses nothing.
  reading.ws.close();
  await waitUntil(() => session.clients.size === 1);
  stalled.reset = false;
  stalled.ws.send("yes 0123456789012345678901234567890123456789 | head -c 30000000; echo alone-'over'\r");
  stalled.ws.pause();
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(waiting() < 2 * 1024 * 1024, `a program nobody is reading waits, ${waiting()} bytes were held`);
  stalled.ws.resume();
  await waitUntil(() => stalled.tail.includes('alone-over'), 20_000);
  assert.ok(stalled.tail.includes('alone-over') && !stalled.reset, 'the only device sees all of the output');
  // Closed while printing: the handle count at the end of this file is watching.
  stalled.ws.send('yes\r');
  await waitUntil(() => stalled.tail.includes('y\r\ny\r\n'));
  stalled.ws.close();
}

// What a browser sends while the gateway asks Herdr about its tabs is held, up to a point.
async function checkEarlyFlood(wsBase, grid, statePath) {
  await writeFile(`${statePath}.slow`, '');
  const ws = new WebSocket(`${wsBase}/ws/pty?face=4&slot=0`);
  let output = '';
  let why = 'still open';
  ws.on('message', (raw) => { output += raw; });
  ws.on('close', (code, reason) => { why = `${code} ${reason}`; });
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  for (let sent = 0; sent < 32; sent += 1) ws.send('x'.repeat(64 * 1024));
  await waitUntil(() => why !== 'still open');
  await rm(`${statePath}.slow`);
  assert.equal(why, '1013 too much typed too soon', 'the page is told why, with a code it retries');
  assert.equal(output, '\x1bc', 'and nothing but a clean terminal to print it on');
  assert.equal(grid.sessions.has('4.0'), false, 'no window is opened for it');
}

// A window that cannot reach its tab may be on any other, so it is closed, not typed into.
async function checkLostWindows(wsBase, statePath) {
  const open = async (query) => {
    const ws = new WebSocket(`${wsBase}/ws/pty?${query}`);
    let output = '';
    ws.on('message', (raw) => { output += raw; });
    let why = 'still open';
    ws.once('close', (code, reason) => { why = `${code} ${reason}`; });
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    ws.send('meant for my own tab\r');
    await waitUntil(() => why !== 'still open', 8000);
    return { why, output };
  };

  const shut = await open('face=0&slot=0&tab=w9%3At99');
  assert.equal(shut.why, '1013 its Herdr tab is closed');
  assert.equal(shut.output, '\x1bc', 'no window is opened for a tab that is not there');

  // Every try types the keys into whatever is on screen, so the page must not go on trying.
  await writeFile(`${statePath}.rebound`, '');
  const rebound = await open('face=0&slot=0');
  await rm(`${statePath}.rebound`);
  assert.equal(rebound.why, '1011 Herdr did not open its Go to picker');
  assert.doesNotMatch(rebound.output, /echo:/, 'nothing that was typed is delivered');
  assert.ok(rebound.output.endsWith('\x1bc'), 'the page gets its terminal back with line wrapping on, to say why');
}

// The tab a window opens on can hold anything, and a box in the middle of the screen looks
// just like Herdr's own welcome. Until the window is on its own tab, that program gets the
// prefix and nothing that a person types, whether Herdr answers late or never.
async function checkBoxedProgram(wsBase, statePath) {
  for (const answer of ['late', 'deaf']) {
    await writeFile(`${statePath}.${answer}`, '');
    const ws = new WebSocket(`${wsBase}/ws/pty?face=1&slot=0`);
    let output = '';
    let why = 'still open';
    ws.on('message', (raw) => { output += raw; });
    ws.on('close', (code, reason) => { why = `${code} ${reason}`; });
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    ws.send(sizeFrame(61, 27));
    await waitUntil(() => output.includes('┌'));
    const typing = setInterval(() => {
      for (const keys of ['\r', '\x1b', '\t', '\x1b[A', 'y', '\x1b[<0;30;13M']) if (ws.readyState === ws.OPEN) ws.send(keys);
    }, 100);
    await waitUntil(() => output.includes('echo:^Bg/w9:p2:') || why !== 'still open', 8000);
    clearInterval(typing);
    ws.close();
    await rm(`${statePath}.${answer}`);
    assert.equal(await readFile(`${statePath}.program`, 'utf8'), '\x02', `the program got what a person typed, with the prefix answered ${answer === 'late' ? 'late' : 'never'}`);
    await rm(`${statePath}.program`);
    if (answer === 'late') assert.match(output, /echo:\^Bg\/w9:p2:size:27 61/, 'a late answer is still an answer');
    else assert.equal(why, '1011 Herdr needs you: open it in a terminal once');
  }
}

// The cloud's window sits in a terminal the platform owns, and has the same rule to keep.
async function checkCloudWindow(herdr) {
  for (const rows of [24, 10]) {
    const window = pty.spawn(process.execPath, ['infra/runtime/bin/cube-window', '2'], {
      cols: 80,
      rows,
      env: { ...process.env, CODING_CUBE_ROOT: process.cwd(), CODING_CUBE_HERDR: herdr },
    });
    let output = '';
    window.onData((chunk) => { output += chunk; });
    const exited = new Promise((resolve) => window.onExit(resolve));
    await waitUntil(() => output.includes('window:clean'));
    window.write('too soon\r');
    // As above: a row less in time, and the way back not.
    window.resize(80, rows - 1);
    await waitUntil(() => output.includes('Go to'));
    window.resize(80, rows);
    await waitUntil(() => output.includes('echo:too soon:') && output.includes(`paint:${rows} 80`));
    window.kill();
    await exited;
    const steered = Math.max(rows - 1, 12);
    assert.match(output, new RegExp(`echo:\\^Bg/w9:p2:size:${steered} 80[^]*paint:${steered - 1} 80[^]*echo:too soon:`), 'what is typed early waits for the tab, and a short window is taller until then');
    assert.match(output.slice(output.indexOf('echo:^Bg')), new RegExp(`paint:${rows} 80`), 'and then it gets its size back');
  }
}

// A program prints as it exits, and hangs there if its terminal has been paused and is not
// read again, holding the terminal open for as long as the gateway runs.
async function checkClosedWindows(wsBase, grid) {
  const running = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const handles = () => (process.platform === 'darwin' ? openPtyHandles() : 0);
  const open = async (face) => {
    const ws = new WebSocket(`${wsBase}/ws/pty?face=${face}&slot=0`);
    let output = '';
    ws.on('message', (raw) => { output = (output + raw).slice(-4000); });
    ws.on('error', () => {});
    await new Promise((resolve) => ws.once('open', resolve));
    ws.send(sizeFrame(100, 30));
    await waitUntil(() => output.includes(`echo:^Bg/w9:p${face + 1}:`));
    return { ws, session: grid.sessions.get(`${face}.0`), output: () => output };
  };
  const waiting = ({ session }) => Math.max(...[...session.clients].map((client) => client.bufferedAmount));
  const before = handles();

  const quiet = await open(0);
  quiet.ws.close();
  await waitUntil(() => !running(quiet.session.pty.pid));
  assert.equal(running(quiet.session.pty.pid), false, 'a closed window must be able to print its way out');

  const busy = await open(1);
  busy.ws.send('flood\r');
  await waitUntil(() => busy.output().includes('flood flood'));
  busy.ws.close();
  await waitUntil(() => !running(busy.session.pty.pid));
  assert.equal(running(busy.session.pty.pid), false, 'a window closed while it is printing must exit');

  const vanished = await open(2);
  vanished.ws.send('flood\r');
  await waitUntil(() => vanished.output().includes('flood flood'));
  vanished.ws.pause();
  await waitUntil(() => waiting(vanished) > 1024 * 1024);
  vanished.ws.terminate();
  await waitUntil(() => !running(vanished.session.pty.pid));
  assert.equal(running(vanished.session.pty.pid), false, 'a window held back for a device that vanished must exit');

  // The same, for one that wakes up and leaves properly, and for a gateway shutting down.
  for (const shutDown of [false, true]) {
    const held = await open(2);
    held.ws.send('flood\r');
    await waitUntil(() => held.output().includes('flood flood'));
    held.ws.pause();
    await waitUntil(() => waiting(held) > 1024 * 1024);
    if (shutDown) grid.closeAll();
    else {
      held.ws.close();
      held.ws.resume();
    }
    await waitUntil(() => !running(held.session.pty.pid));
    assert.equal(running(held.session.pty.pid), false, `a window held back must exit when ${shutDown ? 'the gateway closes' : 'its device leaves'}`);
    held.ws.terminate();
  }
  await waitUntil(() => handles() <= before);
  assert.ok(handles() <= before, 'no closed window may keep its terminal open');

  // A device still draining when its window has gone must not touch the descriptor: by then
  // it can be another face's terminal.
  const slow = await open(3);
  const quick = new WebSocket(`${wsBase}/ws/pty?face=3&slot=0`);
  await new Promise((resolve, reject) => quick.once('open', resolve).once('error', reject));
  await waitUntil(() => slow.session.clients.size === 2);
  slow.ws.pause();
  const gone = new Promise((resolve) => quick.once('close', resolve));
  quick.send('leave\r');
  await gone;
  const sizes = [];
  slow.session.pty.resize = (...size) => { sizes.push(size); };
  slow.ws.resume();
  await new Promise((resolve) => { slow.ws.once('close', resolve); });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(sizes, [], 'a window that has gone is never resized');
}

function rejectsInvalidResize(wsBase) {
  const ws = new WebSocket(`${wsBase}/ws/pty?face=5&slot=3`);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('invalid resize frame was not rejected')), 4000);
    ws.once('error', reject);
    ws.once('open', () => ws.send(sizeFrame(10, 5)));
    ws.once('close', (code) => {
      clearTimeout(timeout);
      assert.equal(code, 1003, 'malformed resize frame should close the socket');
      resolve();
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A client that cannot name its face in the URL says it in a first frame, and may have typed
// before it and after it. All of it arrives, in the order it was sent.
async function checkHelloOrder(wsBase) {
  const ws = new WebSocket(`${wsBase}/ws`);
  let output = '';
  ws.on('message', (raw) => { output += raw; });
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  ws.send('said=before\r');
  ws.send(JSON.stringify({ face: 7, slot: 0 }));
  ws.send('said="$said-after"\r');
  ws.send('echo "order:$said:$CODING_CUBE_FACE"\r');
  await waitUntil(() => output.includes('order:before-after:7'));
  assert.ok(output.includes('order:before-after:7'), `what was typed around the hello arrives in order; saw:\n${output}`);
  ws.close();
}

async function waitUntil(check, ms = 4000) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
}

function waitForNeedle(state, needle, ms) {
  if (state.buffer.includes(needle)) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      state.waiters.delete(check);
      reject(new Error(`timeout waiting for ${needle}; saw:\n${state.buffer}`));
    }, ms);

    const check = () => {
      if (!state.buffer.includes(needle)) return;
      clearTimeout(timeout);
      state.waiters.delete(check);
      resolve();
    };

    state.waiters.add(check);
  });
}

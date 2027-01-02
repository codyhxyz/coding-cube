import { isPageActive, onPageActivity } from './activity.js';
import { airSwipeSupported, createAirSwipe } from './air-swipe.js';
import { DEFAULT_AGENTCORE_ORIGIN, DEFAULT_WEB_ORIGIN, pairingUrl, parseFragment } from './connection-config.js';
import {
  activeHost,
  connectionPlan,
  hosted,
  hostHttp,
  isLoopbackHost,
  listHosts,
  markConnected,
  removeHost,
  setActiveHost,
} from './connection.js';
import { capClipPath, capPadding, capSize, clampFaces, DEFAULT_FACES, FACETS, frontFace, MAX_FACES, MIN_FACES, neighbourFace, netArea, setFaceCount } from './facets.js';
import { trackKeyboardInset } from './keyboard-inset.js';
import { createKeyRow } from './key-row.js';
import { demoCommands } from './local-shell.js';
import { chooseLook, currentLook, LOOKS, onLook } from './looks.js';
import { qrSvg } from './qr.js';
import { createScene } from './scene.js';
import { SpaceController } from './space.js';
import { createStartup } from './startup.js';
import { TerminalFleet } from './terminals.js';
import { createOriginTransport, createSessionId, createShellTransport } from './transport.js';
import { createWorkspaceLifecycle, describeActivity, sleepPolicy } from './workspace.js';

const $ = (id) => document.getElementById(id);
const rig = $('rig');
const portList = $('port-list');
const net = $('net');
const faceCountInput = $('face-count');
const lookChoices = $('look-choices');
const gravityInput = $('zero-gravity');
const swipeInput = $('air-swipe');
const swipeCamera = $('air-swipe-camera');
const status = $('connect-status');
const connectPanel = $('connect-panel');
const connectForm = $('connect-form');
const connectHostInput = $('connect-host');
const connectTokenInput = $('connect-token');
const hostList = $('host-list');
const hostDirect = $('host-direct');
const hostQr = $('host-qr');
const desktopShells = $('desktop-shells');
const workspaceLive = $('workspace-live');
// Which Herdr tabs a computer's faces open on. Above the fleet because building the first
// transport already refers to it.
const startup = createStartup({
  openTabs: () => fleet.transport.openTabs(),
  onAvailable: (available) => { $('startup-setting').hidden = !available; },
});
const HANDOFF_KEY = 'coding-cube.handoff';
const SWIPE_HINT_KEY = 'coding-cube.swipe-hint';
const SWIPE_HINT_TIMES = 3;
// A bounce-back this fast means the host never answered. Declared here because
// connectHost() runs while this module is still evaluating.
const HANDOFF_WINDOW_MS = 12_000;
// One runtimeSessionId per browser, kept across reloads: that id IS the workspace, so
// minting a fresh one would silently strand the previous machine's files. Declared above
// the fleet because building its transport reads it during module evaluation.
const AGENTCORE_SESSION_KEY = 'coding-cube.agentcore.session';
// How many faces the prism has. Read before the first transport is built because
// /prepare carries it, and applied to FACETS before anything renders or attaches.
const FACE_COUNT_KEY = 'coding-cube.faces';
let faceCount = storedFaceCount();
setFaceCount(faceCount);
let connectionState = 'connecting';
let connectAttempt = 0;
// Set while a cloud transport exists: one /prepare call that re-reads state, phase and
// busy-ness. Held here because the popover asks for it, not the transport.
let refreshWorkspace = null;
// A cancelled wake must stay cancelled through a tab switch, or returning to the page
// silently restarts the machine the user just declined to wait for.
let cloudCancelled = false;

// Six terminals retrying and a workspace waking from sleep are the same picture. This
// is the thing that tells them apart, and it must exist before the first transport is
// built, because building one already has something to say.
const lifecycle = createWorkspaceLifecycle({
  onChange: renderLifecycle,
  refresh: () => refreshWorkspace?.(),
});
lifecycle.update({ faceCount });

// Memoised, and that is load-bearing rather than an optimisation: without it the private
// browsing branch mints a *different* id on every call, so nothing that compares this against
// anything — adoptSessionId's termination guard especially — could ever agree with itself.
let cubeSessionId = null;
function agentcoreSessionId() {
  if (cubeSessionId) return cubeSessionId;
  try {
    cubeSessionId = localStorage.getItem(AGENTCORE_SESSION_KEY);
    if (!cubeSessionId) {
      cubeSessionId = createSessionId('cube-');
      localStorage.setItem(AGENTCORE_SESSION_KEY, cubeSessionId);
    }
  } catch {
    // Private browsing: a per-tab workspace is still better than no terminal.
    cubeSessionId = createSessionId('cube-');
  }
  return cubeSessionId;
}

// Take the server's session id and rebuild against it. The id is baked into the transport at
// construction — it keys the scrollback store and rides every mint — so it cannot be swapped
// underneath a live one. Deferred, because this runs inside the ensureWorkspace() the
// transport is still awaiting, exactly like adoptServedFaceCount().
//
// Terminates rather than loops: the new id is written to storage first, so the rebuilt
// transport reads it back and the next answer matches.
function adoptSessionId(next) {
  if (next === agentcoreSessionId()) return;
  cubeSessionId = next;
  try {
    localStorage.setItem(AGENTCORE_SESSION_KEY, next);
  } catch {
    // Private browsing. The in-memory value above still holds for this tab's lifetime, which
    // is what stops the rebuild below from 409ing straight back into here.
  }
  setTimeout(() => {
    fleet.detach();
    fleet.setTransport(transportForHost());
    connectHost();
  }, 0);
}

// The minter serves the Cube, so a page that came from one is already same-origin with
// its API — which is the entire reason it serves it, since Chrome 151 refuses an https
// page's fetch to loopback outright. Resolved once and cached: it depends only on
// location.origin, which cannot change without a reload. The saved host's own address
// stays the fallback for a page served by something that is not a minter.
let cloudBase = null;
async function resolveCloudBase(fallback) {
  if (cloudBase) return cloudBase;
  // An operator who pointed the cloud at a specific API — a multi-user mint endpoint, say —
  // means it, and the probe below must not quietly outvote them. Only the built-in default
  // is superseded by a minter answering on this origin. MULTI_USER.md warns about exactly
  // this: "a deployment that ever put the page behind the same host as the API would
  // silently take the same-origin branch instead", which is now the shipped arrangement.
  if (fallback && fallback !== DEFAULT_AGENTCORE_ORIGIN) return (cloudBase = fallback);
  try {
    const response = await fetch('/session', { signal: AbortSignal.timeout(5000) });
    // Checked on the body, not the status: a static host that answers unknown paths
    // with its index page would otherwise look like a minter. `minter` is how a refusal
    // still identifies itself — a deployment missing its AWS secrets is this origin's
    // problem to report, and looking elsewhere for the API would bury that.
    const body = await response.json().catch(() => null);
    if (body?.runtimeArn || body?.minter) return (cloudBase = location.origin);
  } catch {
    // Not served by a minter. Fall through to whatever the saved host names.
  }
  return (cloudBase = fallback);
}

// A host is either an origin the browser can reach directly, or an AgentCore runtime
// reached through a local minter. Everything else about the Cube is identical.
function transportForHost(host = activeHost()) {
  if (host.kind !== 'agentcore') {
    refreshWorkspace = null;
    lifecycle.update({ cloud: false });
    return createOriginTransport(host, { tabFor: startup.tabFor });
  }
  const fallbackBase = host.origin.replace(/\/+$/, '');
  const sessionId = agentcoreSessionId();
  const ask = async (path) => {
    const base = await resolveCloudBase(fallbackBase);
    // Read fresh on every call rather than captured when the transport was built, so pairing
    // takes effect on the next mint instead of after a reload.
    const code = activeHost().token;
    const response = await fetch(`${base}${path}`, {
      signal: AbortSignal.timeout(20_000),
      headers: code ? { 'x-cube-token': code } : undefined,
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      // Under CUBE_SESSION_POLICY=pinned the server owns the session id and answers 409 with
      // the one to use. Adopting it is what makes pinning safe to turn on: without it every
      // call 409s forever. Costs one failed cycle, then holds for the life of the browser.
      if (response.status === 409 && body?.sessionId) adoptSessionId(body.sessionId);
      const error = new Error(body?.error || `minter answered ${response.status}`);
      error.code = body?.code;
      throw error;
    }
    return body;
  };
  // Every wake goes through here, so this is where the interface learns that one is
  // happening — before the first shell is minted, not after six of them have failed.
  const prepare = async () => {
    lifecycle.update({ preparing: true, error: null });
    try {
      // faces=N is the whole contract: the gateway ensures that many Herdr tabs exist
      // and answers with faces[] of that length. It never removes a tab, so shrinking
      // the prism leaves the hidden ones running with whatever is mid-task in them.
      const report = await ask(`/prepare?sessionId=${encodeURIComponent(sessionId)}&faces=${faceCount}`);
      // `busy` is the container's own report of which panes hold a working agent. A
      // minter that does not forward it leaves that unproven rather than assumed.
      adoptServedFaceCount(report);
      lifecycle.update({ preparing: false, everStarted: true, workspace: report, busy: report?.busy ?? null });
      return report;
    } catch (error) {
      lifecycle.update({
        preparing: false,
        error: {
          message: error.message,
          auth: error.code === 'AWS_LOGIN_REQUIRED',
          pairing: error.code === 'PAIRING_REQUIRED',
        },
      });
      throw error;
    }
  };
  refreshWorkspace = () => prepare().catch(() => {
    // The lifecycle already carries the failure; a rejected refresh has nothing to add.
  });
  lifecycle.update({ cloud: true, cancelled: false, error: null, workspace: null, busy: null, faces: 0, faceCount });

  return createShellTransport({
    name: host.name,
    sessionId,
    // Only the fallback for transport.faces before the first /prepare answers; the
    // gateway's faces[] supersedes it, so a later change of the setting cannot strand
    // a stale count here.
    faces: faceCount,
    mintUrl: async (shellId) => (await ask(`/mint?shellId=${encodeURIComponent(shellId)}&sessionId=${encodeURIComponent(sessionId)}`)).url,
    // Also returns the face -> terminal_id map, from the same call that materialises
    // /mnt/workspace. The transport refuses to open a shell until it resolves.
    ensureWorkspace: prepare,
  });
}

const scene = createScene({
  rig,
  viewport: $('viewport'),
  names: portList,
  net,
  room: $('room'),
  lines: $('lines'),
  needsScreens: () => fleet.repaint(),
});
const fleet = new TerminalFleet({
  slot: 0,
  transport: transportForHost(),
  onConnection(open) {
    // How many configured faces are actually live is what separates "Waking · Opening
    // terminals…" from "Ready", and it costs no extra call to know.
    lifecycle.update({ faces: open });
    // The health check on return reports background failures without stale UI.
    if (!isPageActive()) return;
    if (!open && connectionState === 'connected') setConnectionState('lost');
    if (open && connectionState !== 'connected') setConnectionState('connected');
  },
  onCtrlChange: (armed) => keyRow.setCtrl(armed),
  onPaint: (face, canvas) => scene.painted(face, canvas),
  onWaiting: showWaiting,
  onPrinting: (face, printing) => net.querySelector(`[data-face="${face}"]`)?.classList.toggle('is-printing', printing),
  commands: demoCommands(),
});
const space = new SpaceController({
  viewport: $('viewport'),
  rig,
  onFocus(face) {
    fleet.focus(face);
    updatePortState(face);
    // The local shell is a real terminal, so the keys matter even unattached.
    if (matchMedia('(pointer: coarse)').matches) {
      document.body.classList.add('is-terminal-focused');
      keyRow.show();
    }
  },
  onMove(pose) {
    rig.dispatchEvent(new Event('pose'));
    showFront(frontFace(pose));
  },
  onRelease() {
    updatePortState(null);
    document.body.classList.remove('is-terminal-focused');
    keyRow.hide();
    fleet.blur();
  },
});
const keyRow = createKeyRow({
  element: $('key-row'),
  onKey: (key) => fleet.sendKey(key),
  onCtrl: (armed) => fleet.setCtrlArmed(armed),
  onRelease: () => space.leave(),
  async onPaste() {
    try {
      fleet.paste(await navigator.clipboard.readText());
      keyRow.reportPaste(true);
    } catch {
      keyRow.reportPaste(false);
    }
  },
});
// The side a cap was entered from, so swiping back off the Crown or Keel returns there.
let swipeSide = 0;
const swipe = createAirSwipe({
  video: $('air-swipe-video'),
  onSwipe(direction) {
    const current = space.focused ?? frontFace(space.rotation);
    if (!FACETS.find((facet) => facet.face === current)?.cap) swipeSide = current;
    const next = neighbourFace(current, direction, swipeSide);
    if (next !== null) space.focus(next);
  },
  onReady(ready) {
    document.body.classList.toggle('is-swipe-ready', ready);
    if (ready) showSwipeHint();
  },
  onStatus(status, active) {
    $('air-swipe-status').value = status;
    if (active === undefined) return;
    swipeInput.checked = active;
    document.body.classList.toggle('has-air-swipe', active);
  },
});

renderFaces();
renderPorts();
renderComputers();
trackKeyboardInset();
// Terminals come up immediately and are typeable with or without a computer.
fleet.start();
fleet.setWindowActive(isPageActive());
space.bind();
connectHost();

// The bounds are the measured shell ceiling, not two numbers typed into the markup.
faceCountInput.min = String(MIN_FACES);
faceCountInput.max = String(MAX_FACES);
faceCountInput.value = String(faceCount);
gravityInput.checked = space.zeroGravity;
showFaceCount(faceCount);
renderLooks();
onLook(renderLooks);

faceCountInput.addEventListener('input', () => showFaceCount(clampFaces(faceCountInput.value)));
// Rebuilt on change, not input: dragging six to ten would otherwise tear the whole
// fleet down and back up four times on the way, once per step the thumb passes over.
faceCountInput.addEventListener('change', () => applyFaceCount(faceCountInput.value));
gravityInput.addEventListener('change', () => space.setZeroGravity(gravityInput.checked));

// Without WebGPU there is nothing to offer, so the setting is never shown rather than
// shown as unsupported to somebody who did not ask for it.
$('air-swipe-settings').hidden = !airSwipeSupported();
if (airSwipeSupported()) {
  navigator.mediaDevices?.addEventListener('devicechange', refreshCameras);
  refreshCameras();
}
swipeInput.addEventListener('change', async () => {
  if (!swipeInput.checked) {
    swipe.disable();
    return;
  }
  swipeInput.disabled = true;
  swipeInput.checked = await swipe.enable(swipeCamera.value);
  swipeInput.disabled = false;
  await refreshCameras();
});
swipeCamera.addEventListener('change', async () => {
  swipeCamera.disabled = true;
  await swipe.selectCamera(swipeCamera.value);
  swipeCamera.disabled = false;
});

onPageActivity((active) => {
  fleet.setWindowActive(active);
  // A backgrounded tab is not asking for workspace details, and every refresh is an
  // /invocations call that resets the idle timer it is reporting on.
  if (!active) lifecycle.setDetailInterest(false);
  // Returning to the tab is the natural moment to re-check; no polling needed.
  // Always re-probe: the host may have gone away while we were backgrounded.
  if (active) connectHost();
});


connectForm.addEventListener('submit', (event) => {
  event.preventDefault();
  clearCancel();
  const host = switchHost(connectHostInput.value, { token: connectTokenInput.value.trim() });
  if (!host) {
    showMessage('That is not an address. Try something like mymac.tailnet.ts.net.');
    return;
  }
  connectTokenInput.value = '';
  connectHost({ requested: true });
});
// A pasted pairing link carries both halves; split it so the user does not have to.
connectHostInput.addEventListener('input', () => {
  const { host, token } = parseFragment(connectHostInput.value.split('#')[1] || '');
  if (!host && !token) return;
  if (host) connectHostInput.value = host;
  if (token) connectTokenInput.value = token;
});
$('connect-paste').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    const { host, token } = parseFragment(text.split('#')[1] || '');
    if (!host && !token) {
      showMessage('That clipboard text has no pairing link in it.');
      return;
    }
    if (host) connectHostInput.value = host;
    if (token) connectTokenInput.value = token;
    connectForm.requestSubmit();
  } catch {
    showMessage("This browser won't share the clipboard. Paste the link into the address field instead.");
  }
});
// Opening the panel or taking the command is the signal that a host may be about
// to appear; only then is it worth watching loopback. It is also the moment the plan
// allows a workspace to be asked how it is doing — see setDetailInterest.
connectPanel.addEventListener('toggle', (event) => {
  lifecycle.setDetailInterest(event.newState === 'open' && connectionState === 'connected');
  if (event.newState === 'open') watchForHost();
});
$('startup-choose').addEventListener('click', async () => {
  $('settings-panel').hidePopover();
  if (!(await startup.reopen())) return;
  fleet.detach();
  fleet.attach();
});
$('install-copy').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  watchForHost();
  try {
    await navigator.clipboard.writeText($('install-command').textContent.trim());
    button.textContent = 'Copied';
  } catch {
    // Selecting it is what is left when the clipboard is unavailable.
    getSelection()?.selectAllChildren($('install-command'));
    button.textContent = 'Selected';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 1600);
});

/**
 * @param {{requested?: boolean}} [options] `requested` when a person asked for this
 *   connection — a host row, Retry, the form. It is the difference between answering a
 *   question and volunteering one, and on a first paint nobody has asked anything.
 */
async function connectHost({ requested = false } = {}) {
  // A newer attempt supersedes any probe still in flight, so tapping Connect
  // always takes effect and a slow probe never reports on the wrong computer.
  const attempt = ++connectAttempt;
  const wasConnected = connectionState === 'connected';
  try {
    // The cloud's origin is a local minter, not a machine with a gateway on it, so the
    // loopback affordances below are about "this computer" specifically.
    const cloud = activeHost().kind === 'agentcore';
    // A declined wake is a decision, not a transient failure; only clearCancel() undoes it.
    if (cloud && cloudCancelled) return;
    // On the hosted page the cloud is the Pages Functions minter, and that one fails
    // closed by design (site/lib/cloud.js authorize()): without a pairing code every call
    // it answers is a guaranteed 401. Asking anyway converts something this browser
    // already knows into a red alarm about a machine a first-time visitor has never heard
    // of. Do not ask. The six faces are already real shells running in this page, so there
    // is nothing to fall back TO — this is the demo, and the demo is the front door.
    //
    // Only when hosted. A page served from a local minter reaches an ungated one on its
    // own origin (resolveCloudBase), where no pairing code exists to be missing.
    if (hosted && cloud && !activeHost().token) {
      setConnectionState('demo');
      if (requested) {
        askForCode();
        showMessage('The cloud is private. Enter its pairing code to use it.');
      }
      return;
    }
    // Before anything waits, because a newer attempt nobody asked for can replace this one.
    if (requested) fleet.retryNow();
    if (!cloud && isLoopbackHost()) desktopShells.href = hostHttp('/');
    const plan = connectionPlan();
    if (plan.type === 'mixed-content') {
      hostDirect.href = plan.directUrl;
      hostDirect.hidden = false;
      setConnectionState('unpaired');
      // This page is https and the host has no TLS, so it can only be reached on
      // its own address. Go there rather than making the user do it by hand. If we
      // land back here within seconds the host was unreachable, so stop and explain
      // instead of bouncing the user between two dead ends.
      if (plan.host.token && !justHandedOff(plan.host.origin)) {
        rememberHandoff(plan.host.origin);
        showMessage(`Opening ${plan.host.name} directly…`);
        location.href = plan.directUrl;
        return;
      }
      showMessage(`${plan.host.name} did not answer. It has no https address, so this page cannot reach it.`);
      return;
    }
    hostDirect.hidden = true;

    // Re-probing a working host should not flash a failure before it resolves.
    if (!wasConnected) setConnectionState('connecting');
    // Each transport owns its own honest reachability question: /health for an origin,
    // or whether the AgentCore minter can actually sign a shell URL for the cloud.
    const probe = await fleet.transport.probe();
    if (attempt !== connectAttempt) return;
    if (probe.reason === 'unauthorized') {
      setConnectionState('unpaired');
      showMessage('That computer needs its pairing code. It is printed where Coding Cube is running.');
      return;
    }
    // Only reachable once somebody has entered a code, because an unpaired browser never
    // gets this far. So it is a wrong code, not a bewildering one — say which.
    if (probe.code === 'PAIRING_REQUIRED') {
      setConnectionState('unpaired');
      askForCode();
      showMessage('That pairing code did not work. Check it and try again.');
      lifecycle.update({ error: { message: 'That pairing code did not work.', pairing: true } });
      return;
    }
    if (!probe.ok) throw new Error(probe.reason || 'unreachable');

    markConnected();
    lifecycle.update({ error: null });
    setConnectionState('connected');
    showMessage('');
    renderComputers();
    // The QR pairs a phone with this computer. A cloud host's origin is a minter that
    // serves no /api/host/info, so asking it is a console error on every cloud connect
    // and a question about the wrong machine either way.
    if (cloud) hostQr.hidden = true;
    else refreshPairingCode();
    // Last, because it can wait on a person. Until they answer, every face keeps the shell
    // it already has.
    if (!cloud) await startup.decide(activeHost());
    if (attempt !== connectAttempt) return;
    fleet.attach();
  } catch (error) {
    if (attempt !== connectAttempt) return;
    setConnectionState(wasConnected ? 'lost' : 'unpaired');
    // A cloud failure has a cause the user cannot possibly guess, and saying nothing turns it
    // into six terminals retrying forever. The minting API is served from the hosted origin
    // now, so an unreachable one means this page is not that origin — a local copy, or one
    // opened from a file — rather than a helper somebody forgot to start.
    if (activeHost().kind === 'agentcore') {
      const unreachable = /failed to fetch|networkerror|load failed/i.test(error.message);
      const message = unreachable
        ? `The cloud is served from ${DEFAULT_WEB_ORIGIN.replace(/^https?:\/\//, '')}. Open it there; this page cannot reach it.`
        : `Cloud unavailable: ${error.message}`;
      showMessage(message);
      lifecycle.update({ error: { message, auth: /aws login|refusing/i.test(error.message) } });
    } else if (/^Herdr /.test(error.message)) {
      showMessage(error.message);
    } else if (requested) {
      showMessage(`${activeHost().name} did not answer. Check that Coding Cube is running on it.`);
    }
  }
}

function setConnectionState(state) {
  connectionState = state;
  document.body.classList.toggle('is-demo', state === 'demo');
  document.body.classList.toggle('is-connected', state === 'connected');
  // In demo there is no cloud workspace to have a lifecycle, and claiming one would put
  // "Sleeping" on a machine that was never asked to exist. Clearing the error with it
  // matters because a stale one would keep saying "Needs attention".
  if (state === 'demo') lifecycle.update({ cloud: false, error: null, preparing: false, faces: 0 });
  else lifecycle.update({ cloud: activeHost().kind === 'agentcore', connection: state });
  renderComputers();
}

// The form, open, with everything but the code already filled in.
function askForCode() {
  $('host-add').open = true;
  connectHostInput.value = activeHost().origin;
  if (connectPanel.matches(':popover-open')) connectTokenInput.focus();
}

function showMessage(text) {
  $('connect-message').textContent = text;
}

/** What this page is plugged into, in one line. Everything longer is in the panel. */
function connection() {
  const host = activeHost();
  const life = lifecycle.snapshot();
  if (connectionState === 'demo') return { invite: true };
  // The words the workspace has for itself beat anything the socket count can say.
  if (life.state) {
    return { name: host.name, note: [life.label, life.elapsed].filter(Boolean).join(' '), tone: life.tone, detail: life.detail, action: life.action };
  }
  if (connectionState === 'connecting') return { name: host.name, note: 'Connecting', tone: 'busy' };
  if (connectionState === 'lost') return { name: host.name, note: 'Reconnecting', tone: 'busy', action: 'Retry now' };
  if (connectionState === 'unpaired') {
    // Somebody who has never had a computer here is not missing one.
    if (!host.lastConnected && !host.token) return { invite: true };
    return { name: host.name, note: 'Not answering', tone: 'bad', action: 'Retry' };
  }
  return { name: host.name, note: '', tone: 'ok' };
}

function renderLifecycle(snapshot, { stateChanged } = {}) {
  renderComputers();
  // The state, never the clock: a counter ticking into a live region would interrupt
  // terminal input once a second, which is worse than saying nothing.
  //
  // A state of null clears it rather than skipping the write. Building the cloud
  // transport announces itself before connectHost() has decided anything, so a first-time
  // visitor was told "Sleeping. Never started." and then dropped into the demo — leaving a
  // screen reader holding a sentence about a machine that this page never asked to exist.
  if (stateChanged) {
    workspaceLive.textContent = snapshot.state
      ? [snapshot.label, snapshot.detail, snapshot.note]
        .filter(Boolean)
        // Sentence boundaries are what a screen reader pauses on, and a detail that is
        // already a sentence must not end up with two full stops.
        .map((part) => (/[.!?…]$/.test(part) ? part : `${part}.`))
        .join(' ')
      : '';
  }
}

// Cancel is real, and it is the only cancel that would not be a lie: nothing can
// interrupt an AgentCore boot, but the six faces can stop retrying into a machine that
// is not answering and hand the keyboard back to the local shells.
function cancelWake() {
  cloudCancelled = true;
  fleet.detach();
  lifecycle.update({ cancelled: true, preparing: false, faces: 0 });
  setConnectionState('unpaired');
}

// Only an explicit request overrides a cancelled wake; returning to the tab does not.
function clearCancel() {
  if (!cloudCancelled) return;
  cloudCancelled = false;
  lifecycle.update({ cancelled: false, error: null });
}

// Keep the click's user activation: browsers use it for the native Local Network
// permission that protects Tailscale addresses. Reloading here silently denies
// that permission and also leaves the old host's sockets attached.
function switchHost(origin, options) {
  const previous = activeHost().origin;
  const host = setActiveHost(origin, options);
  if (host && host.origin !== previous) {
    startup.reset();
    fleet.detach();
    fleet.setTransport(transportForHost(host));
  }
  return host;
}

// While the install command is running there is nothing to click, so the page
// watches loopback and finishing the command becomes the whole ceremony. Bounded
// on purpose: a visitor who is not installing anything should not have their
// browser hammering localhost in the background. Chained timeouts rather than an
// interval, so a slow probe cannot stack requests on itself.
const WATCH_FOR_MS = 5 * 60_000;
let watchingUntil = 0;

function watchForHost(durationMs = WATCH_FOR_MS) {
  // Nothing to watch from the hosted page: an https page's fetch to loopback is refused
  // outright, and it does not need one — the installer starts the cube and opens its own
  // tab with the pairing code already in the fragment.
  if (activeHost().kind === 'agentcore' || !isLoopbackHost()) return;
  const alreadyWatching = watchingUntil > Date.now();
  watchingUntil = Math.max(watchingUntil, Date.now() + durationMs);
  if (alreadyWatching) return;

  const tick = async () => {
    if (connectionState === 'connected' || Date.now() > watchingUntil) {
      watchingUntil = 0;
      return;
    }
    if (isPageActive()) await connectHost();
    if (connectionState !== 'connected') setTimeout(tick, 2000);
    else watchingUntil = 0;
  };
  setTimeout(tick, 2000);
}

function justHandedOff(origin) {
  try {
    const [last, at] = (sessionStorage.getItem(HANDOFF_KEY) || '').split('@');
    return last === origin && Date.now() - Number(at) < HANDOFF_WINDOW_MS;
  } catch {
    return false;
  }
}

function rememberHandoff(origin) {
  try {
    sessionStorage.setItem(HANDOFF_KEY, `${origin}@${Date.now()}`);
  } catch {
    // Private browsing; worst case is one extra hop.
  }
}

// The QR only exists once the host reports a tailnet address it can be reached on.
async function refreshPairingCode() {
  try {
    const info = await (await fetch(hostHttp('/api/host/info'))).json();
    if (!info.tsOrigin || !info.token) {
      hostQr.hidden = true;
      return;
    }
    const link = pairingUrl(info.webOrigin, info.tsOrigin, info.token);
    $('host-qr-image').innerHTML = qrSvg(link);
    $('host-qr-direct').textContent = `${info.tsOrigin}/#token=${info.token}`;
    hostQr.hidden = false;
  } catch {
    hostQr.hidden = true;
  }
}

// The status button and the list of computers, from the same facts, so they cannot
// contradict each other. This runs once a second during a wake, so it must not take the
// keyboard away from somebody who has tabbed into the list.
function renderComputers() {
  const now = connection();
  status.classList.toggle('is-invite', Boolean(now.invite));
  status.dataset.tone = now.tone || '';
  $('connect-status-label').textContent = now.invite ? 'Attach a computer' : now.name;
  $('connect-status-note').textContent = now.note || '';

  const held = hostList.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  hostList.replaceChildren(...knownHosts().map((host) => hostRow(host, now)));
  if (held) hostList.querySelector(`[data-key="${CSS.escape(held)}"]`)?.focus();

  // Plan section 4: say the policy in plain language rather than leaving sleep to be
  // discovered. No number, because the idle timeout lives in the runtime's
  // lifecycleConfiguration and nothing reaches the browser to read it.
  const cloud = activeHost().kind === 'agentcore' && !now.invite;
  $('host-policy').textContent = cloud ? sleepPolicy() : '';
  $('host-policy').hidden = !cloud;
}

function knownHosts() {
  const current = activeHost().origin;
  const hosts = listHosts();
  // Loopback on a custom port and the default entry are the same machine, so the list
  // would otherwise show "This computer" twice. The cloud's origin is a local minter
  // rather than a machine you could open a terminal on, so it is never that duplicate —
  // without this the two loopback entries hide each other, whichever one is selected.
  const sameMachine = (host) => host.kind !== 'agentcore' && isLoopbackHost(host.origin);
  const currentIsSameMachine = hosts.some((host) => sameMachine(host) && host.origin === current);
  return hosts.filter((host) => !sameMachine(host) || host.origin === current || !currentIsSameMachine);
}

function hostRow(host, now) {
  const current = host.origin === activeHost().origin && !now.invite;
  const cloud = host.kind === 'agentcore';
  const item = document.createElement('li');
  item.classList.toggle('is-current', current);

  const use = rowButton(host, 'use');
  use.setAttribute('aria-current', String(current));
  // The cloud's origin is the minter's address. That is not where the terminals are, so
  // the cloud says what it does instead of where it is.
  const where = cloud ? 'Sleeps when idle' : host.origin.replace(/^https?:\/\//, '');
  const last = describeActivity({ cloud, connection: 'idle', lastConnected: host.lastConnected });
  use.innerHTML = `<i data-tone="${current ? now.tone : ''}"></i><span><strong></strong><small></small></span>`;
  use.querySelector('strong').textContent = host.name;
  const line = use.querySelector('small');
  if (current) {
    const word = document.createElement('b');
    word.textContent = `${now.note || 'Connected'}.`;
    line.append(word, ` ${now.detail || where}`);
  } else {
    line.textContent = last && last !== 'never started' ? `${where}, ${last}` : where;
  }
  use.addEventListener('click', () => {
    clearCancel();
    switchHost(host.origin);
    connectHost({ requested: true });
  });
  item.append(use);

  if (current && now.action) {
    const act = rowButton(host, 'act');
    act.className = 'outline';
    act.textContent = now.action;
    act.addEventListener('click', () => {
      if (lifecycle.state === 'waking') {
        cancelWake();
        return;
      }
      clearCancel();
      connectHost({ requested: true });
    });
    item.append(act);
  } else if (!host.builtIn) {
    const drop = rowButton(host, 'drop');
    drop.className = 'quiet';
    drop.textContent = 'Forget';
    drop.setAttribute('aria-label', `Forget ${host.name}`);
    drop.addEventListener('click', () => {
      removeHost(host.origin);
      renderComputers();
    });
    item.append(drop);
  }
  return item;
}

function rowButton(host, role) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.key = `${role} ${host.origin}`;
  return button;
}

// The prism's shape is data: styles.css owns the transforms and each panel carries
// only its own angle, so the same rules draw a square prism and a ten-face drum.
function renderFaces() {
  const count = FACETS.length;
  rig.style.setProperty('--sides', String(FACETS.filter((facet) => !facet.cap).length));
  // Null at six faces, and an unset property is what styles.css falls back on — so the
  // square prism's caps keep the cube's exact square panel rather than a clip that
  // happens to trace it.
  setOrClear(rig, '--cap-size', capSize(count));
  setOrClear(rig, '--cap-padding', capPadding(count));
  rig.replaceChildren(...FACETS.map((facet) => {
    const panel = document.createElement('article');
    panel.className = `panel panel--${facet.cap ? 'cap' : 'side'}`;
    panel.dataset.face = String(facet.face);
    panel.style.setProperty('--panel-angle', `${facet.angle}deg`);
    // Per panel, not per rig: the two caps look at the drum from opposite sides, so at
    // an odd side count their polygons are mirror images rather than the same shape.
    if (facet.cap) setOrClear(panel, '--cap-clip', capClipPath(count, facet.angle));
    panel.setAttribute('aria-label', `${facet.name} terminal`);

    const surface = document.createElement('div');
    surface.className = 'terminal-surface';
    // TerminalFleet.start() finds its host element by this id and no other way.
    surface.id = `terminal-${facet.face}`;

    panel.append(surface);
    return panel;
  }));
}

// Every face twice: on the map, and by name for Hairline to lay along the cube's edges. The
// map is the one a keyboard or a screen reader gets.
function renderPorts() {
  const go = (facet, className) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.face = String(facet.face);
    button.addEventListener('click', () => {
      if (space.focused === facet.face) space.leave();
      else space.focus(facet.face);
    });
    return button;
  };
  net.style.setProperty('--sides', String(FACETS.filter((facet) => !facet.cap).length));
  net.replaceChildren(...FACETS.map((facet) => {
    const button = go(facet, 'net-face');
    button.style.gridArea = netArea(facet);
    button.setAttribute('aria-label', `Face ${facet.face + 1}, ${facet.name}`);
    button.setAttribute('aria-pressed', 'false');
    button.append(String(facet.face + 1));
    return button;
  }));
  portList.replaceChildren(...FACETS.map((facet) => {
    const button = go(facet, 'port-button');
    button.dataset.index = String(facet.face + 1);
    button.tabIndex = -1;
    button.append(facet.name);
    return button;
  }));
}

// The face turned towards you, whether or not you are in it.
function showFront(face) {
  for (const button of net.children) button.classList.toggle('is-front', Number(button.dataset.face) === face);
}

function storedFaceCount() {
  try {
    const saved = localStorage.getItem(FACE_COUNT_KEY);
    return saved === null ? DEFAULT_FACES : clampFaces(saved);
  } catch {
    // Private browsing; the default prism is still the right one to draw.
    return DEFAULT_FACES;
  }
}

function rememberFaceCount(count) {
  try {
    localStorage.setItem(FACE_COUNT_KEY, String(count));
  } catch {
    // Worst case the choice lasts until reload.
  }
}

// The gateway clamps out-of-range counts and answers with faces[] of the length it
// actually served, so that length — not what we asked for — is how many panes exist.
// Following it keeps a stale or hand-edited setting from leaving panels with nothing
// behind them. Deferred because this runs inside the ensureWorkspace the transport is
// still awaiting, and rebuilding the fleet underneath it would strand that open.
function adoptServedFaceCount(report) {
  const served = Array.isArray(report?.faces) ? report.faces.length : 0;
  if (!served) return;
  // Lifecycle truth changes with the gateway response, before the deferred DOM/fleet
  // rebuild: six open sockets must not briefly make a ten-face workspace look Ready.
  lifecycle.update({ faceCount: served });
  if (served !== faceCount) setTimeout(() => applyFaceCount(served, { persist: false }), 0);
}

function applyFaceCount(value, { persist = true } = {}) {
  const count = clampFaces(value);
  lifecycle.update({ faceCount: count });
  faceCountInput.value = String(count);
  showFaceCount(count);
  if (persist) rememberFaceCount(count);
  if (count === faceCount && FACETS.length === count) return;

  faceCount = count;
  setFaceCount(count);
  space.release();
  renderFaces();
  renderPorts();
  showFront(frontFace(space.rotation));
  rebuildTerminals();
}

// A face count change is the one moment the fleet's membership changes. TerminalFleet
// builds its terminals once, from FACETS, inside start(), and exposes no way to add or
// drop a single face — so the fleet is retired and rebuilt against the fresh panels.
// That is lossless where it matters: the Herdr pane behind each face keeps running
// whatever the browser does, and reattaching replays its screen.
// ponytail: terminals.js should own this as fleet.sync(), so main.js need not reach
// past the one-shot guard in start(). See the report accompanying this change.
function rebuildTerminals() {
  const wasAttached = fleet.attached;
  // detach() is the safe way to drop the sockets: it clears entry.ws before closing,
  // which is what makes the close handler treat each one as superseded rather than
  // scheduling a reconnect into a terminal that is about to be thrown away.
  fleet.detach();
  for (const entry of fleet.entries.values()) {
    entry.shell?.dispose();
    // A browser keeps sixteen of these at once, and takes the room's when a seventeenth is
    // asked for. Six old ones waiting to be collected and ten new ones are enough to do it.
    const drawing = entry.term.element?.querySelector('.xterm-screen canvas:not(.xterm-link-layer)')?.getContext('webgl2');
    entry.term.dispose();
    drawing?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  fleet.entries.clear();
  showWaiting([]);
  // The old host elements are gone from the DOM; start() re-observes the new ones.
  fleet.resizeObserver.disconnect();
  fleet.openCount = 0;
  fleet.focusedFace = null;
  fleet.started = false;
  fleet.start();
  fleet.setWindowActive(isPageActive());
  if (wasAttached) fleet.attach();
  lifecycle.update({ faces: 0 });
}

function showFaceCount(count) {
  $('face-count-value').value = String(count);
}

function renderLooks() {
  const { id: current, ground } = currentLook();
  document.querySelector('meta[name="theme-color"]').content = ground;
  if (!lookChoices.childElementCount) {
    lookChoices.append(...Object.entries(LOOKS).map(([id, { name }]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.look = id;
      button.append(name);
      button.addEventListener('click', () => chooseLook(id));
      return button;
    }));
  }
  for (const button of lookChoices.children) button.setAttribute('aria-pressed', String(button.dataset.look === current));
}

// A face that wants somebody says so on the cube, on the map and by name.
function showWaiting(faces) {
  scene.setWaiting(faces);
  for (const button of [...net.children, ...portList.children]) {
    const waiting = faces.includes(Number(button.dataset.face));
    button.classList.toggle('is-waiting', waiting);
    button.title = waiting ? 'Waiting for you' : '';
  }
}

function updatePortState(face) {
  for (const button of net.children) button.setAttribute('aria-pressed', String(Number(button.dataset.face) === face));
}

function setOrClear(element, property, value) {
  if (value === null) element.style.removeProperty(property);
  else element.style.setProperty(property, value);
}

async function refreshCameras() {
  const selected = swipe.cameraId() || swipeCamera.value;
  try {
    const devices = await swipe.cameras();
    swipeCamera.replaceChildren(...devices.map((device, index) => new Option(device.label || `Camera ${index + 1}`, device.deviceId)));
    if (!devices.length) swipeCamera.append(new Option('Default camera', ''));
    swipeCamera.disabled = !devices.length;
    if (devices.some((device) => device.deviceId === selected)) swipeCamera.value = selected;
  } catch {
    swipeCamera.replaceChildren(new Option('Camera list unavailable', ''));
    swipeCamera.disabled = true;
  }
}

// The hint names the gesture the first few times a hand is seen, then the glow alone
// says it. Storage can be missing or refuse; then the hint just keeps showing.
function showSwipeHint() {
  let shown = 0;
  try {
    shown = Number(localStorage.getItem(SWIPE_HINT_KEY)) || 0;
    localStorage.setItem(SWIPE_HINT_KEY, String(shown + 1));
  } catch {}
  $('swipe-hint').hidden = shown >= SWIPE_HINT_TIMES;
}

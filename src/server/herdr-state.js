import { execFile } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  clampFaceCount,
  DEFAULT_FACE_COUNT,
  MAX_FACE_COUNT,
  MIN_FACE_COUNT,
} from '../../public/app/face-count.js';
// See plainLabel() for the "[1] Face 1" reported for a tab created as "Face 1".
import { plainLabel } from '../../public/app/herdr.js';

export { clampFaceCount, DEFAULT_FACE_COUNT, MAX_FACE_COUNT, MIN_FACE_COUNT } from '../../public/app/face-count.js';

const execFileAsync = promisify(execFile);

// True when the error is selectCubeFaces() failing closed on a missing cube
// workspace. Read paths use this to heal by provisioning instead of throwing:
// the workspace can disappear out from under a running server (closed by hand
// in HerdR, or a herdr restart that dropped its state), and without the
// fallback every attach keeps throwing "found 0" forever — the Retry button
// the UI offers can never repair it. selectCubeFaces() itself stays strict;
// only the server's read paths heal, via idempotent ensureCubeWorkspace().
export function isMissingCubeWorkspace(error, workspaceLabel = DEFAULT_WORKSPACE) {
  return error instanceof Error
    && error.message === `expected exactly one HerdR workspace named "${workspaceLabel}"; found 0`;
}

const EVENT_TYPES = [
  'workspace.created',
  'workspace.renamed',
  'workspace.closed',
  'tab.created',
  'tab.renamed',
  'tab.closed',
  'pane.created',
  'pane.closed',
  'pane.moved',
  'pane.agent_detected',
];
export const DEFAULT_WORKSPACE = 'Coding Cube';

// faceCount null means "however many Face tabs exist", floored at MIN_FACE_COUNT so a
// workspace that has lost a tab still fails closed exactly as it always did instead of
// quietly reporting a smaller cube.
export async function readHerdrState(executable = 'herdr', workspaceLabel = DEFAULT_WORKSPACE, faceCount = null) {
  return cubeState(await runHerdr(executable, ['api', 'snapshot']), workspaceLabel, faceCount);
}

// The cube owns one ordinary Herdr workspace. Make its tabs idempotently so local and
// cloud hosts need no separate setup ceremony, while leaving every unrelated workspace
// and tab alone.
//
// It only ever CREATES. Shrinking the cube from ten faces to six stops rendering four
// panes; it must not close them, because someone may have an agent mid-task in Face 9,
// and a tab closed here is that agent's work destroyed with no way back. Growing again
// finds those same tabs and reattaches the same panes.
//
// Runs one at a time per workspace. Reading a snapshot, deciding what is missing and
// then creating it is not atomic, and this function has several callers that overlap:
// ten faces attaching at once each ask for a different width, and the container's
// health sweep reconciles on its own timer. Two overlapping runs both see "Face 7
// absent" and both create it — and cubeSetupPlan() then refuses that workspace
// forever, so the cube is dead until a human closes tabs by hand. Measured against a
// live herdr: widening six faces to ten produced "Face 7, Face 7, Face 8, Face 8" and
// four faces that never opened again.
const provisioning = new Map();

export function ensureCubeWorkspace(
  executable = 'herdr',
  workspaceLabel = DEFAULT_WORKSPACE,
  cwd = process.cwd(),
  faceCount = DEFAULT_FACE_COUNT,
) {
  // A failed run must not poison the queue: the caller behind it is usually the sweep
  // that exists to repair exactly that failure.
  const run = (provisioning.get(workspaceLabel) ?? Promise.resolve())
    .then(() => provisionCube(executable, workspaceLabel, cwd, faceCount));
  provisioning.set(workspaceLabel, run.then(() => {}, () => {}));
  return run;
}

async function provisionCube(executable, workspaceLabel, cwd, faceCount) {
  const count = clampFaceCount(faceCount).faces;
  let envelope = await runHerdr(executable, ['api', 'snapshot']);
  const plan = cubeSetupPlan(envelope, workspaceLabel, count);
  let workspaceId = plan.workspaceId;

  if (!workspaceId) {
    const created = await runHerdr(executable, ['workspace', 'create', '--cwd', cwd, '--label', workspaceLabel, '--no-focus']);
    workspaceId = created.result.workspace.workspace_id;
    await runHerdr(executable, ['tab', 'rename', created.result.tab.tab_id, 'Face 1']);
    plan.createFaces.shift();
  } else if (plan.renameTabId) {
    await runHerdr(executable, ['tab', 'rename', plan.renameTabId, 'Face 1']);
    plan.createFaces.shift();
  }

  for (const face of plan.createFaces) {
    await runHerdr(executable, ['tab', 'create', '--workspace', workspaceId, '--cwd', cwd, '--label', `Face ${face}`, '--no-focus']);
  }

  if (!plan.workspaceId || plan.renameTabId || plan.createFaces.length) {
    envelope = await runHerdr(executable, ['api', 'snapshot']);
  }
  return cubeState(envelope, workspaceLabel, count);
}

// The plan names tabs to create and never tabs to remove — see ensureCubeWorkspace().
export function cubeSetupPlan(envelope, workspaceLabel = DEFAULT_WORKSPACE, faceCount = DEFAULT_FACE_COUNT) {
  const count = clampFaceCount(faceCount).faces;
  const snapshot = envelope?.result?.snapshot;
  if (!snapshot) throw new Error('HerdR snapshot is missing');

  const workspaces = labelled(snapshot.workspaces, workspaceLabel);
  if (workspaces.length > 1) {
    throw new Error(`expected at most one HerdR workspace named "${workspaceLabel}"; found ${workspaces.length}`);
  }
  const allFaces = Array.from({ length: count }, (_, index) => index + 1);
  if (!workspaces.length) return { workspaceId: null, renameTabId: null, createFaces: allFaces };

  const workspaceId = workspaces[0].workspace_id;
  const tabs = snapshot.tabs.filter(({ workspace_id }) => workspace_id === workspaceId);
  const createFaces = [];
  for (const face of allFaces) {
    const matches = labelled(tabs, `Face ${face}`);
    if (matches.length > 1) throw new Error(`HerdR workspace "${workspaceLabel}" contains duplicate tabs named "Face ${face}"`);
    if (!matches.length) createFaces.push(face);
  }

  const seed = createFaces.length === count && tabs.length === 1 && /^\d+$/.test(plainLabel(tabs[0], 1)) ? tabs[0].tab_id : null;
  return { workspaceId, renameTabId: seed, createFaces };
}

function cubeState(envelope, workspaceLabel, faceCount = null) {
  return selectCubeFaces(envelope, workspaceLabel, faceCount).map(({ face, workspace, tab, pane }) => ({
    face,
    session: 'default',
    workspace: workspaceLabel,
    tabId: tab.tab_id,
    paneId: pane.pane_id,
    terminalId: pane.terminal_id,
    snapshot: {
      ...envelope,
      result: {
        ...envelope.result,
        snapshot: {
          ...envelope.result.snapshot,
          focused_workspace_id: workspace.workspace_id,
          focused_tab_id: tab.tab_id,
          focused_pane_id: pane.pane_id,
        },
      },
    },
  }));
}

async function runHerdr(executable, args) {
  const { stdout } = await execFileAsync(executable, ['--session', 'default', ...args], { maxBuffer: 10 * 1024 * 1024 });
  return JSON.parse(stdout);
}

// Position is where the item sits in the list a person sees, so `items` has to be one
// whole list: every workspace, or every tab of one workspace.
function labelled(items, label) {
  return items.filter((item, index) => plainLabel(item, index + 1) === label);
}

export function isHerdrStopped(error) {
  return `${error?.stdout}${error?.stderr}`.includes('server_not_running');
}

export function readHerdrSnapshot(executable) {
  return runHerdr(executable, ['api', 'snapshot']);
}

// What the startup window needs to tell one tab from another at a glance, and nothing
// else: what it is, which project, what state it is in, and who is working in it.
// Ordered by who wants a person soonest, then by who changed most recently, because the
// page fills the faces from the top of this list.
const ATTENTION = ['blocked', 'done', 'working', 'idle'];

export function listHerdrTabs(envelope, workspaceLabel = DEFAULT_WORKSPACE) {
  const snapshot = envelope?.result?.snapshot;
  if (!snapshot) throw new Error('HerdR snapshot is missing');
  const changed = new Map(snapshot.agents.map((agent) => [agent.pane_id, agent.state_change_seq ?? 0]));

  const tabs = snapshot.workspaces.flatMap((workspace, index) => {
    const workspaceName = plainLabel(workspace, index + 1);
    return snapshot.tabs
      .filter(({ workspace_id }) => workspace_id === workspace.workspace_id)
      .map((tab, position) => {
        const panes = snapshot.panes.filter(({ tab_id }) => tab_id === tab.tab_id);
        const agents = panes.filter(({ agent }) => agent);
        const name = plainLabel(tab, position + 1);
        const [lead = panes[0]] = agents;
        return {
          id: tab.tab_id,
          // Herdr calls an unnamed tab by its number, which says nothing about it.
          name: /^\d*$/.test(name) ? lead?.terminal_title_stripped || path.basename(lead?.cwd || '') || 'shell' : name,
          workspace: workspaceName,
          own: workspaceName === workspaceLabel,
          agent: lead?.agent ?? null,
          status: agents.length ? tab.agent_status : 'shell',
          panes: panes.length,
          changed: Math.max(0, ...agents.map(({ pane_id }) => changed.get(pane_id) ?? 0)),
        };
      });
  });
  const rank = ({ status }) => (ATTENTION.includes(status) ? ATTENTION.indexOf(status) : ATTENTION.length);
  return tabs
    .sort((a, b) => rank(a) - rank(b) || b.changed - a.changed)
    .map(({ changed: _, ...tab }) => tab);
}

// Where a window has to go to open on this tab: the pane that has the focus in it, and how
// many rows the Go to picker lists above that pane. The picker matches a pane id anywhere
// in a row, so "w5:p1" also finds "w5:p12"; it lists rows in workspace, tab, pane order.
export function locateTab(envelope, tabId) {
  const panes = panesInOrder(envelope);
  const target = envelope.result.snapshot.layouts?.find(({ tab_id }) => tab_id === tabId)?.focused_pane_id
    ?? panes.find(({ tab_id }) => tab_id === tabId)?.pane_id;
  return target ? { paneId: target, above: rowsAbove(panes, target) } : null;
}

function rowsAbove(panes, paneId) {
  return panes.filter(({ pane_id }) => pane_id.toLowerCase().includes(paneId.toLowerCase())).findIndex(({ pane_id }) => pane_id === paneId);
}

// Whether the picker still has this pane where locateTab() found it.
export function stillLocated(envelope, { paneId, above }) {
  return rowsAbove(panesInOrder(envelope), paneId) === above;
}

function panesInOrder(envelope) {
  const snapshot = envelope?.result?.snapshot;
  if (!snapshot) throw new Error('HerdR snapshot is missing');
  return snapshot.workspaces
    .flatMap(({ workspace_id: id }) => snapshot.tabs.filter((tab) => tab.workspace_id === id))
    .flatMap(({ tab_id: id }) => snapshot.panes.filter((pane) => pane.tab_id === id));
}

// The same for a face's own Face N tab, or null when the cube's workspace has none. Unlike
// selectCubeFaces() it does not mind what the person has done with the tab since.
export function locateFace(envelope, workspaceLabel, face) {
  const snapshot = envelope?.result?.snapshot;
  if (!snapshot) throw new Error('HerdR snapshot is missing');
  const [workspace] = labelled(snapshot.workspaces, workspaceLabel);
  const tabs = snapshot.tabs.filter(({ workspace_id }) => workspace_id === workspace?.workspace_id);
  const [tab] = labelled(tabs, `Face ${face + 1}`);
  return tab ? locateTab(envelope, tab.tab_id) : null;
}

// The panes /ping judges: every terminal in the session. A face is a whole Herdr
// window, so an agent can be running in any tab or workspace someone opened from one —
// not only in the Face N tabs the windows start on — and every one of them must hold the
// microVM awake. Hidden faces are covered for the same reason: shrinking the cube closes
// a window, never a pane.
//
// Only meaningful on a host whose Herdr belongs to the cube, which is the container.
export function sessionPaneIds(envelope) {
  const snapshot = envelope?.result?.snapshot;
  if (!snapshot) throw new Error('HerdR snapshot is missing');
  return snapshot.panes.filter(({ terminal_id }) => terminal_id).map(({ pane_id }) => pane_id);
}

// How many "Face n" tabs the workspace holds, counting up from 1 and stopping at the
// first gap. Capped at the ten-shell ceiling so a stray "Face 11" someone made by hand
// cannot widen the cube past what AgentCore will serve.
export function countCubeFaces(envelope, workspaceLabel = DEFAULT_WORKSPACE) {
  const snapshot = envelope?.result?.snapshot;
  const [workspace] = labelled(snapshot?.workspaces ?? [], workspaceLabel);
  if (!workspace) return 0;
  const tabs = snapshot.tabs.filter(({ workspace_id }) => workspace_id === workspace.workspace_id);
  // A face only counts if it is whole. selectCubeFaces() refuses a snapshot over a tab
  // that has lost its pane, and one broken face nobody is even looking at must not take
  // the visible cube down with it — the sweep repairs it on the next pass.
  const usable = (face) => {
    const matches = labelled(tabs, `Face ${face}`);
    if (matches.length !== 1) return false;
    const panes = snapshot.panes.filter(({ tab_id }) => tab_id === matches[0].tab_id);
    return panes.length === 1 && Boolean(panes[0].terminal_id);
  };
  let count = 0;
  while (count < MAX_FACE_COUNT && usable(count + 1)) count += 1;
  return count;
}

export function selectCubeFaces(envelope, workspaceLabel = DEFAULT_WORKSPACE, faceCount = null) {
  const snapshot = envelope?.result?.snapshot;
  if (!snapshot) throw new Error('HerdR snapshot is missing');

  const workspaces = labelled(snapshot.workspaces, workspaceLabel);
  if (workspaces.length !== 1) {
    throw new Error(`expected exactly one HerdR workspace named "${workspaceLabel}"; found ${workspaces.length}`);
  }

  const workspace = workspaces[0];
  const workspaceTabs = snapshot.tabs.filter(({ workspace_id }) => workspace_id === workspace.workspace_id);
  // More tabs than were asked for is not an error — that is what a shrunken cube looks
  // like, and the surplus is somebody's live work. Fewer still is: the floor keeps a
  // workspace that has lost a tab failing closed so reconciliation repairs it.
  const count = faceCount === null || faceCount === undefined
    ? Math.max(MIN_FACE_COUNT, countCubeFaces(envelope, workspaceLabel))
    : clampFaceCount(faceCount).faces;

  return Array.from({ length: count }, (_, face) => {
    const label = `Face ${face + 1}`;
    const tabs = labelled(workspaceTabs, label);
    if (tabs.length !== 1) throw new Error(`HerdR workspace "${workspaceLabel}" must contain exactly one tab named "${label}"`);
    const tab = tabs[0];
    const panes = snapshot.panes.filter(({ tab_id }) => tab_id === tab.tab_id);
    if (panes.length !== 1 || !panes[0].terminal_id) {
      throw new Error(`tab "${label}" must contain exactly one terminal pane`);
    }
    return { face, workspace, tab, pane: panes[0] };
  });
}

// onEvent receives each event unmodified, because /ping needs the agent_status the
// 250 ms change debounce throws away.
export async function watchHerdrState(executable, onChange, onDisconnect, onEvent = null) {
  // Every pane in the session: `pane.agent_status_changed` cannot be subscribed without a
  // pane_id, so a pane left out here is an agent nothing is watching. A pane created
  // after this point arrives as pane.created, and the caller reopens the stream for it.
  const paneIds = sessionPaneIds(await runHerdr(executable, ['api', 'snapshot']));
  const { stdout } = await execFileAsync(executable, ['--session', 'default', 'status', 'server']);
  const socketPath = stdout.match(/^socket:\s*(.+)$/m)?.[1];
  if (!socketPath) throw new Error('HerdR did not report its default session socket');

  let socket;
  let changeTimer;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearTimeout(changeTimer);
    socket?.destroy();
  };
  const changed = () => {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      if (!stopped) onChange();
    }, 250);
  };

  await new Promise((resolve, reject) => {
    socket = net.createConnection(socketPath);
    const id = 'coding-cube';
    let buffer = '';
    let ready = false;

    const fail = (error) => {
      if (stopped) return;
      if (!ready) reject(error);
      else {
        stop();
        onDisconnect();
      }
    };

    socket.on('connect', () => socket.write(`${JSON.stringify({
      id,
      method: 'events.subscribe',
      params: {
        subscriptions: [
          ...EVENT_TYPES.map((type) => ({ type })),
          ...paneIds.map((paneId) => ({ type: 'pane.agent_status_changed', pane_id: paneId })),
        ],
      },
    })}\n`));
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('HerdR event stream closed')));
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) continue;

        let message;
        try {
          message = JSON.parse(line);
        } catch (error) {
          fail(error);
          return;
        }
        if (message.error) {
          fail(new Error(message.error.message));
          return;
        }
        if (message.id === id) {
          ready = true;
          resolve();
        } else if (message.event) {
          onEvent?.(message);
          changed();
        }
      }
    });
  });

  return stop;
}

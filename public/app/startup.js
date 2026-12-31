// What a Herdr computer opens with. A person who already has tabs running is asked once:
// put those on the cube, or start a workspace of its own. Nothing is made in Herdr until
// they answer.
//
// It never blocks. The window floats over a cube that already works, closing it leaves
// plain shells, and an automated browser is not asked at all — see startMode().

import { FACETS } from './facets.js';
import { PLAIN_SHELL } from './herdr.js';

const STORE_KEY = 'coding-cube.start.v1';
const MODES = new Set(['ask', 'existing', 'new', 'shell']);
// The order faces are filled in. Fore, Port and Crown are the three in view at rest, so
// the tabs that most need a person land where they are seen without turning the cube.
const FILL_ORDER = [0, 3, 4, 2, 5, 1, 6, 7, 8, 9];
const STATUS = { blocked: 'needs you', done: 'done', working: 'working', idle: 'idle', shell: 'shell' };

// `?start=` answers the question from the address: ask, existing, new or shell. A browser
// being driven by a script gets plain shells unless it says otherwise, because nobody is
// there to answer, and because the tabs on offer are somebody's live agents.
export function startMode(search, automated) {
  const asked = new URLSearchParams(search).get('start');
  if (MODES.has(asked)) return asked;
  return automated ? 'shell' : null;
}

// Which tab goes on which face: where it was last time if it is still open, then the
// tabs most in need of a person, in the order the gateway sent them. A face someone gave
// a plain shell keeps it. A face left over is null, which also opens a plain shell but is
// filled again as soon as there is a tab to put there.
export function arrange(tabs, faces, last = {}) {
  const spare = new Set(tabs.map(({ id }) => id));
  const placed = {};
  const order = FILL_ORDER.filter((face) => faces.includes(face));
  for (const face of order) {
    if (last[face] === PLAIN_SHELL) placed[face] = PLAIN_SHELL;
    else if (spare.delete(last[face])) placed[face] = last[face];
  }
  const rest = spare.values();
  for (const face of order) placed[face] ??= rest.next().value ?? null;
  return placed;
}

// Puts a tab on a face. A tab is only ever on one, so if it was elsewhere the two trade.
export function place(placed, face, id) {
  const next = { ...placed, [face]: id };
  const from = Object.keys(placed).find((other) => placed[other] === id);
  if (id !== PLAIN_SHELL && from !== undefined && Number(from) !== face) next[from] = placed[face];
  return next;
}

export function createStartup({ openTabs, onAvailable = () => {} }) {
  let origin = null;
  let choice = null;
  let deciding = null;
  let panel = null;

  function reset() {
    panel?.remove();
    panel = null;
    choice = null;
    deciding = null;
    origin = null;
    onAvailable(false);
  }

  // Resolves once it is known what the faces open on. Safe to call on every reconnect:
  // the answer is kept, and a question still on screen is not asked twice.
  function decide(host) {
    if (origin !== host.origin) {
      reset();
      origin = host.origin;
    }
    if (choice) return Promise.resolve();
    deciding ??= settle(host.origin).catch((error) => {
      if (origin === host.origin) deciding = null;
      throw error;
    });
    return deciding;
  }

  async function settle(from) {
    const mode = startMode(location.search, navigator.webdriver);
    if (mode === 'shell') {
      console.info('Coding Cube: plain shells, no startup window. Use ?start=new, ?start=existing or ?start=ask for Herdr.');
      choice = { mode };
      return;
    }
    const tabs = await openTabs();
    if (origin !== from) return;
    onAvailable(Boolean(tabs));
    const last = read(localStorage)[from];
    const saved = read(sessionStorage)[from] ?? (last?.ask === false ? last : null);

    if (mode === 'ask' && tabs) choice = await ask(tabs, last);
    else if (mode === 'new' || !tabs?.length) choice = { mode: 'new' };
    else if (mode === 'existing') choice = existing(tabs, last);
    else if (saved) choice = saved.mode === 'existing' ? existing(tabs, saved) : { mode: saved.mode };
    // Only the cube's own workspace is open, and that is what a new one would be.
    else if (tabs.every(({ own }) => own)) choice = { mode: 'new' };
    else choice = await ask(tabs, last);
  }

  const existing = (tabs, last) => ({
    mode: 'existing',
    faces: arrange(tabs, FACETS.map(({ face }) => face), last?.faces),
  });

  // Asking again, from Settings. True when the faces have to be reopened.
  async function reopen() {
    if (panel || !choice) return false;
    const next = await ask(await openTabs(), { ...read(localStorage)[origin], ...choice }, choice);
    if (next === choice) return false;
    choice = next;
    return true;
  }

  // `onSkip` is what closing the window means: plain shells on the way in, and no change
  // for somebody who opened it from Settings.
  function ask(tabs, last, onSkip = { mode: 'shell' }) {
    const from = origin;
    return new Promise((resolve) => {
      const opener = document.activeElement;
      panel = buildPanel({
        tabs,
        last,
        placed: existing(tabs, last).faces,
        done(answer, remember) {
          panel.remove();
          panel = null;
          opener?.focus?.();
          if (answer) {
            write(localStorage, from, { ...answer, faces: answer.faces ?? last?.faces, ask: !remember });
            // Reloading this browser tab is not starting again.
            write(sessionStorage, from, answer);
          }
          resolve(answer ?? onSkip);
        },
      });
      document.body.append(panel);
      panel.querySelector('[data-default]').focus();
    });
  }

  return {
    decide,
    reopen,
    reset,
    // What the gateway is told to open on a face. Null leaves it to the gateway, which
    // gives each face its own tab in the cube's workspace.
    tabFor(face) {
      if (!choice || choice.mode === 'new') return null;
      return choice.faces?.[face] ?? PLAIN_SHELL;
    },
  };
}

function buildPanel({ tabs, last, placed, done }) {
  const panel = el('section', { className: 'startup', role: 'dialog', id: 'startup' });
  panel.setAttribute('aria-labelledby', 'startup-title');
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  let armed = FILL_ORDER[0];

  const remember = el('input', { type: 'checkbox', checked: last?.ask === false });
  const footer = (...actions) => el('footer', {}, el('label', {}, remember, 'Do not ask again'), ...actions);
  const skip = () => button('startup-quiet', 'Skip', () => done(null));

  function question() {
    const own = tabs.some((tab) => tab.own);
    const open = button('startup-choice', [
      el('strong', {}, 'Open existing Herdr workspace'),
      el('small', {}, summary(tabs)),
    ], faces);
    open.dataset.default = '';
    panel.replaceChildren(
      title('It looks like you already have some Herdr tabs open.'),
      el('div', { className: 'startup-choices' },
        open,
        button('startup-choice', [
          el('strong', {}, own ? 'Open the cube’s own workspace' : 'Create a new workspace'),
          el('small', {}, own ? 'The Face tabs it made before' : `${FACETS.length} fresh tabs, away from the others`),
        ], () => done({ mode: 'new' }, remember.checked))),
      footer(skip()),
    );
  }

  function faces() {
    const net = el('div', { className: 'startup-net is-unfolding' });
    const list = el('div', { className: 'startup-tabs' });
    const open = button('startup-go', 'Open', () => done({ mode: 'existing', faces: placed }, remember.checked));
    open.dataset.default = '';

    const draw = () => {
      const sides = FACETS.filter((facet) => !facet.cap).length;
      net.style.setProperty('--sides', String(sides));
      net.replaceChildren(...FACETS.map((facet) => {
        const tab = byId.get(placed[facet.face]);
        const cell = button('startup-cell', [
          el('small', {}, facet.name),
          el('span', {}, dot(tab), tab?.name ?? 'Plain shell'),
        ], () => {
          armed = facet.face;
          redraw();
          net.querySelector('[aria-pressed="true"]').focus();
        });
        cell.setAttribute('aria-pressed', String(facet.face === armed));
        cell.dataset.fold = facet.cap ? (facet.angle > 0 ? 'up' : 'down') : 'side';
        // The cube unfolded: the front second in the row, the caps above and below it.
        cell.style.gridArea = facet.cap
          ? `${facet.angle > 0 ? 1 : 3} / 2`
          : `2 / ${((facet.ring + 1) % sides) + 1}`;
        return cell;
      }));

      const onFace = new Map(FACETS.map(({ face, name }) => [placed[face], name]));
      const rows = [...tabs, { id: PLAIN_SHELL, name: 'Plain shell', workspace: 'Not in Herdr' }];
      list.replaceChildren(...rows.map((tab, index) => {
        const where = tab.id === PLAIN_SHELL ? null : onFace.get(tab.id);
        const detail = [tab.workspace, tab.agent, tab.panes > 1 && `${tab.panes} panes`].filter(Boolean).join(' · ');
        const row = button('startup-tab', [
          dot(tab),
          el('span', {}, el('strong', {}, tab.name), el('small', {}, detail)),
          el('em', {}, STATUS[tab.status] ?? ''),
          el('b', {}, where ?? ''),
        ], () => {
          placed = place(placed, armed, tab.id);
          const order = FILL_ORDER.filter((face) => FACETS.some((facet) => facet.face === face));
          armed = order[(order.indexOf(armed) + 1) % order.length];
          redraw();
          list.children[index].focus({ preventScroll: true });
        });
        return row;
      }));
    };

    const redraw = () => {
      net.classList.remove('is-unfolding');
      draw();
    };

    draw();
    panel.replaceChildren(
      title('Pick a face, then the tab to put on it.'),
      net,
      list,
      footer(button('startup-quiet', 'Back', () => {
        question();
        panel.querySelector('[data-default]').focus();
      }), open),
    );
    open.focus();
  }

  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') done(null);
  });
  question();
  return panel;
}

function summary(tabs) {
  const counts = ['blocked', 'done', 'working']
    .map((status) => [tabs.filter((tab) => tab.status === status).length, STATUS[status]])
    .filter(([count]) => count)
    .map(([count, word]) => `${count} ${word}`);
  return [`${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}`, ...counts].join(' · ');
}

const title = (text) => el('h2', { id: 'startup-title' }, text);

function dot(tab) {
  const mark = el('i');
  mark.dataset.status = tab?.status ?? 'shell';
  return mark;
}

function button(className, content, onClick) {
  const element = el('button', { type: 'button', className }, ...[content].flat());
  element.addEventListener('click', onClick);
  return element;
}

// Tab names are whatever an agent called itself, so they only ever go in as text.
function el(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

function read(storage) {
  return JSON.parse(storage.getItem(STORE_KEY)) ?? {};
}

function write(storage, origin, value) {
  storage.setItem(STORE_KEY, JSON.stringify({ ...read(storage), [origin]: value }));
}

// Optional sync through a private GitHub Gist.
// You paste a GitHub token that can only touch gists; the app keeps one private gist
// ("up-next.json") and merges it with this device whenever something changes.
import { mergeRemote, syncPayload } from './store.js';

const CFG = 'upnext.sync';
const FILE = 'up-next.json';
const GH = 'https://api.github.com';

let cfg = null;
try { cfg = JSON.parse(localStorage.getItem(CFG)); } catch (e) { cfg = null; }

export const sync = { busy: false, error: null, onChange: null, onStatus: null };

export const isConnected = () => !!(cfg && cfg.token && cfg.gist);
export const lastSynced = () => (cfg && cfg.last) || 0;
export const syncUser = () => (cfg && cfg.user) || '';

function persist() {
  if (cfg) localStorage.setItem(CFG, JSON.stringify(cfg));
  else localStorage.removeItem(CFG);
}

async function gh(path, opts = {}, token = cfg?.token) {
  const res = await fetch(GH + path, {
    ...opts,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (res.status === 401) throw new Error('GitHub rejected the token. Check it was copied fully and has gist access.');
  if (res.status === 404) throw new Error('Sync gist not found. Try disconnecting and connecting again.');
  if (!res.ok) throw new Error(`GitHub error ${res.status}`);
  return res.json();
}

const payload = () => JSON.stringify(syncPayload());

// Every Up Next sync gist on the account, oldest first. Older versions of the app
// could make a second one when two devices connected close together; we always
// use the oldest and fold any others into it, so every device ends up on the same one.
async function findGists(token) {
  const found = [];
  for (let page = 1; page <= 10; page++) {
    const list = await gh(`/gists?per_page=100&page=${page}`, {}, token);
    for (const g of list) if (g.files && g.files[FILE]) found.push(g);
    if (list.length < 100) break;
  }
  return found.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

async function readGist(id, token) {
  const g = await gh(`/gists/${id}`, {}, token);
  const f = g.files?.[FILE];
  if (!f) return null;
  let text = f.content;
  if (f.truncated) text = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
  try { return JSON.parse(text); } catch (e) { return null; }
}

// Merge stray sync gists into the main one and mark them as no longer used.
async function consolidate(token) {
  const all = await findGists(token);
  if (!all.length) return null;
  const main = all[0];
  for (const extra of all.slice(1)) {
    const data = await readGist(extra.id, token).catch(() => null);
    if (data && !data.mergedInto) mergeRemote(data);
    if (!data || !data.mergedInto) {
      await gh(`/gists/${extra.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          description: 'Up Next — old sync copy, merged (safe to delete)',
          files: { [FILE]: { content: JSON.stringify({ app: 'up-next', mergedInto: main.id }) } },
        }),
      }, token).catch(() => {});
    }
  }
  return main.id;
}

export async function connect(token, knownGist) {
  token = token.trim();
  if (!token) throw new Error('Paste your token first');
  const user = await gh('/user', {}, token).catch(() => null);
  let gist = await consolidate(token).catch(() => null) || knownGist;
  if (!gist) {
    const made = await gh('/gists', {
      method: 'POST',
      body: JSON.stringify({ description: 'Up Next — TV tracker sync (private)', public: false, files: { [FILE]: { content: payload() } } }),
    }, token);
    gist = made.id;
  }
  cfg = { token, gist, user: user?.login || '', last: 0, checked: Date.now() };
  persist();
  await syncNow();
  if (sync.error) throw new Error(sync.error);
}

// A link (shown as a QR code) that lets another device join sync without
// copying the token by hand. It stays after the # so it's never sent to a server.
export function linkCode() {
  if (!isConnected()) return null;
  const raw = JSON.stringify({ t: cfg.token, g: cfg.gist });
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function readLinkCode(code) {
  try {
    const d = JSON.parse(atob(code.replace(/-/g, '+').replace(/_/g, '/')));
    return d && d.t ? d : null;
  } catch (e) { return null; }
}

export function disconnect() {
  cfg = null;
  persist();
  sync.error = null;
  status();
}

async function pull() {
  let data = await readGist(cfg.gist, cfg.token);
  // This device was on a copy that's since been merged: follow it to the main one.
  if (data && data.mergedInto) {
    cfg.gist = data.mergedInto; persist();
    data = await readGist(cfg.gist, cfg.token);
  }
  return data;
}

async function push(body) {
  await gh(`/gists/${cfg.gist}`, { method: 'PATCH', body: JSON.stringify({ files: { [FILE]: { content: body } } }) });
}

const status = () => sync.onStatus && sync.onStatus();

let running = null;
let again = false;
export function syncNow() {
  if (!isConnected()) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    sync.busy = true; status();
    try {
      // Once a day, check no other device has ended up on a different sync copy.
      if (Date.now() - (cfg.checked || 0) > 864e5) {
        const main = await consolidate(cfg.token).catch(() => null);
        if (main && main !== cfg.gist) cfg.gist = main;
        cfg.checked = Date.now(); persist();
      }
      const remote = await pull();
      const changed = remote ? mergeRemote(remote) : false;
      const mine = payload();
      if (!remote || remote.mergedInto || JSON.stringify({ ...remote, app: 'up-next', v: 2 }) !== mine) await push(mine);
      cfg.last = Date.now();
      persist();
      sync.error = null;
      if (changed && sync.onChange) sync.onChange();
    } catch (e) {
      sync.error = navigator.onLine === false ? 'Offline — will sync when you reconnect' : (e.message || 'Sync failed');
    } finally {
      sync.busy = false;
      running = null;
      status();
      if (again) { again = false; schedule(); }
    }
  })();
  return running;
}

let timer;
export function schedule(delay = 2500) {
  if (!isConnected()) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, delay);
}

window.addEventListener('online', () => schedule(500));

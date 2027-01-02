// Boots the whole app.js on a fake DOM with a fake server:  node tests/js/app_test.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { install, Element } = require('./dom');

const ROOT = path.resolve(__dirname, '..', '..');
const document = install();
global.location.hash = '#t=testtoken';

// page skeleton (ids used by app.js)
['sidebar', 'projects', 'proj-filter', 'resizer', 'layout', 'empty', 'restore-box', 'toasts', 'menu-root', 'modal-root',
  'btn-claude', 'btn-tasks', 'btn-palette', 'btn-history', 'btn-settings', 'btn-usage', 'update-note', 'usage', 'codex-local', 'codex-server', 'side-files-btn', 'server-stats', 'btn-hide-side', 'show-side', 'st-ssh', 'st-sync', 'pc-net'].forEach((id) => {
  const el = new Element(id.startsWith('btn') || id === 'show-side' ? 'button' : 'div');
  el.setAttribute('id', id);
  document.body.append(el);
});

// xterm + addons
class FakeTerm {
  constructor(o) { this.options = Object.assign({}, o); this.cols = o.cols; this.rows = o.rows; this.written = ''; this.unicode = {}; this.buffer = { active: { length: 0, getLine: () => null } }; }
  open(el) { this.el = el; } loadAddon() {} onData(f) { this.dataCb = f; } onResize() {} onBell() {} onSelectionChange() {}
  attachCustomKeyEventHandler() {} focus() {} write(d) { this.written += d; } reset() { this.written = ''; } dispose() {}
  hasSelection() { return false; } getSelection() { return ''; } clear() {} paste() {} clearSelection() {}
}
global.Terminal = FakeTerm;
const addon = (name) => ({ [name]: class { fit() {} findNext() { return true; } findPrevious() { return true; } onContextLoss() {} dispose() {} } });
Object.assign(global, { FitAddon: addon('FitAddon'), SearchAddon: addon('SearchAddon'), WebLinksAddon: addon('WebLinksAddon'),
  Unicode11Addon: addon('Unicode11Addon'), WebglAddon: addon('WebglAddon') });

// fake server
const calls = [];
const gitStatus = { repo: true, where: 'local', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 2, conflicts: 1, last: 'abc first',
  files: [{ path: 'api/main.go', x: ' ', y: 'M', conflict: false, untracked: false }, { path: 'web/x.ts', x: 'U', y: 'U', conflict: true, untracked: false }] };
let seq = 0;
const apiStatus = () => Object.assign({}, gitStatus, { path: 'cheshmeh-api-service', files: [], conflicts: 0, fetched: Date.now() / 1000 - 180 });
const state = {
  defaultIgnores: ['node_modules', 'dist'],
  version: '9', wsl: false, lastTabs: [], sessions: [],
  server: { configured: true, user: 'esi', host: 'h', port: '225' },
  settings: { fontSize: 13, persianView: 'auto', copyOnSelect: true, confirmClose: true },
  projects: [
    { name: 'cheshmeh', source: 'mutagen', local: '/l/cheshmeh', remote: '/home/esi/cheshmeh', localExists: true,
      sync: { state: 'ok', label: 'in sync', conflicts: 0 }, endpoint: {}, commands: [{ id: 'c1', name: 'web', cmd: 'npm start', where: 'local', cwd: 'web', url: '' }] },
    { name: 'shop', source: 'manual', local: '', remote: '/srv/shop', localExists: false, sync: null, endpoint: {}, commands: [] }
  ]
};
let offline = false;
let compAnswer = null;
let mergeAnswer = null;
let liveJob = null;
let keptItems = [];
let guardAlert = null;          // sync guard pause shown in Sync details
let syncPaused = false, resumeError = '';   // Sync window: a paused project, a Resume the server refuses
let extraSessions = [];
const CONV_VS = '11111111-aaaa-bbbb-cccc-000000000001', CONV_OLD = '11111111-aaaa-bbbb-cccc-000000000002';
let codexSessions = [], peerChats = [];
let fakeRunning = { cheshmeh: [{ pid: 4242, sessionId: CONV_VS, cwd: '/home/esi/cheshmeh', status: 'busy', owner: 'vscode', relay: '', tab: '', tmux: '', started: Date.now() / 1000 - 600, updated: Date.now() / 1000 - 5 }] };
const winOf = {};
let fakeTabs = { sessions: [], windows: [], now: 0 };
const fsTree = {
  '': [{ name: 'cheshmeh-web-app', dir: true, size: 0 }, { name: 'node_modules', dir: true, size: 0, ignored: true }, { name: 'README.md', dir: false, size: 12 }],
  'cheshmeh-web-app': [{ name: 'api', dir: true, size: 0 }, { name: 'web', dir: true, size: 0 }],
  'cheshmeh-web-app/api': [{ name: 'main.go', dir: false, size: 30 }]
};
const now = Date.now() / 1000;
const dockerSummary = { summary: { cheshmeh: { total: 3, running: 2, bad: 1 } }, events: [], seq: 0 };
const containers = [
  { id: 'a1', name: 'cheshmeh-api-1', image: 'api:dev', state: 'running', health: '', exitCode: 0, startedAt: new Date(Date.now() - 7200e3).toISOString(),
    restarts: 0, compose: 'cheshmeh', service: 'api', workdir: '/home/esi/cheshmeh/docker/local', configFiles: '', ports: [{ host: 18080, port: 8080, proto: 'tcp', ip: '0.0.0.0' }], proj: 'cheshmeh' },
  { id: 'b2', name: 'cheshmeh-db-1', image: 'postgres:16', state: 'running', health: 'healthy', exitCode: 0, startedAt: new Date(Date.now() - 60e3).toISOString(),
    restarts: 0, compose: 'cheshmeh', service: 'db', workdir: '/home/esi/cheshmeh/docker/local', configFiles: '', ports: [{ host: 5432, port: 5432, proto: 'tcp', ip: '0.0.0.0' }], proj: 'cheshmeh' },
  { id: 'c3', name: 'cheshmeh-worker-1', image: 'api:dev', state: 'exited', health: '', exitCode: 1, startedAt: '', finishedAt: new Date(Date.now() - 300e3).toISOString(),
    restarts: 4, compose: 'cheshmeh', service: 'worker', workdir: '/home/esi/cheshmeh/docker/local', configFiles: '', ports: [], proj: 'cheshmeh' }];
let tunnels = [{ project: 'cheshmeh', id: 't1', name: 'db', localPort: 5432, remoteHost: '127.0.0.1', remotePort: 5432, on: true, http: false, state: 'up', error: '' }];
let adminUsage = { admin: false };
const usage = { limits: { windows: { five_hour: { used: 0.38, resetsAt: now + 3600 }, seven_day: { used: 0.12, resetsAt: now + 3 * 86400 } }, status: 'allowed', updated: now },
  today: 1.5, week: 7.25, days: [{ day: '2026-11-14', projects: { cheshmeh: 1.2, shop: 0.3 }, total: 1.5 }] };
// the task list on the "server": the same operations as TASKS_PY
const fakeTasks = { tasks: [], rev: 0, n: 0 };
function tasksOp(op) {
  const T = fakeTasks, find = (id) => T.tasks.find((t) => t.id === id);
  if (!op) return { tasks: T.tasks.map((t) => Object.assign({}, t)), rev: T.rev };
  const t = find(op.id);
  const setSt = (x, st) => { if (st && st !== x.status) { x.status = st; x.done = st === 'done'; x.doneAt = x.done ? Date.now() / 1000 : 0; } };
  if (op.op === 'add') { T.tasks.push({ id: 'a' + String(++T.n).padStart(11, '0'), text: op.text, project: op.project || '', prio: op.prio || 2, status: 'todo', done: false, at: 1, doneAt: 0 }); setSt(T.tasks[T.tasks.length - 1], op.status); }
  else if (op.op === 'update' && t) { ['text', 'project', 'prio'].forEach((k) => { if (k in op) t[k] = op[k]; }); setSt(t, op.status || ('done' in op ? (op.done ? 'done' : 'todo') : null)); }
  else if (op.op === 'delete' && t) T.tasks.splice(T.tasks.indexOf(t), 1);
  else if (op.op === 'move' && t) { setSt(t, op.status); const ref = find(op.before || op.after); T.tasks.splice(T.tasks.indexOf(t), 1); T.tasks.splice(ref ? T.tasks.indexOf(ref) + (op.after ? 1 : 0) : T.tasks.length, 0, t); }
  else if (op.op === 'order') { const want = op.ids.map(find); const slots = want.map((x) => T.tasks.indexOf(x)).sort((a, b) => a - b); slots.forEach((at, i) => { T.tasks[at] = want[i]; }); }
  else if (op.op === 'clear') T.tasks = T.tasks.filter((x) => !(x.status === 'done' && (op.project === undefined || x.project === op.project)));
  T.rev++;
  return tasksOp(null);
}
// other AI agents (agents.js): Settings → AI
global.fakeAgents = [{ id: 'opencode', name: 'opencode', command: 'opencode acp', installed: true, on: false, models: [] },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini --experimental-acp', installed: false, on: false }];
// Computers (computers.js): this computer + the server's list of computers
const fakePc = { posts: [], answers: [],
  me: { config: { on: false, name: 'desk', mode: 'new', allow: [], deny: ['sudo *'], projects: [], always: { cheshmeh: ['npm test'] }, output: 'chat' }, state: 'off', error: '', os: 'windows' },
  devs: { devices: [{ id: 'a1b2c3d4e5f6', name: 'laptop', os: 'mac', since: Date.now() / 1000 - 120, online: true }], builds: { cheshmeh: 'server', shop: 'server' }, self: 'ffffffffffff' },
  asks: { asks: [], runs: [], now: Date.now() / 1000, output: 'chat' } };
global.fetch = (url, opts) => {
  if (offline) return Promise.reject(new TypeError('Failed to fetch'));
  const method = (opts && opts.method) || 'GET';
  const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : opts && opts.body;
  calls.push({ method, url, body, headers: opts && opts.headers });
  let res = {};
  if (url === '/api/float-tabs') {
    if (body.action === 'wait') {
      if (calls.filter(c => c.url === url && c.body.action === 'wait').length > 1) return new Promise(() => {});
      res = { selected: 2 };
    } else res = { pinned: true, rail: true };
  }
  else if (url === '/api/state') res = state;
  else if (url === '/api/projects') res = { projects: state.projects };
  else if (url.startsWith('/api/status')) res = { ssh: 'ok', daemon: true };
  else if (url.startsWith('/api/git/cheshmeh/repos')) res = { where: 'local', gitSync: true, repos: ['cheshmeh-api-service', 'cheshmeh-web-app'],
    statuses: { 'cheshmeh-api-service': apiStatus(), 'cheshmeh-web-app': gitStatus } };
  else if (url.startsWith('/api/git/cheshmeh/status?repo=cheshmeh-api-service')) res = apiStatus();
  else if (global.gitFail && url === '/api/git/cheshmeh/' + global.gitFail) return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({ error: "! [rejected] main -> main (fetch first)\nerror: failed to push some refs" }) });
  else if (/^\/api\/git\/cheshmeh\/(pull|push|fetch)$/.test(url)) res = { output: '', status: Object.assign({}, gitStatus, { files: [], conflicts: 0, behind: 0, ahead: 0, fetched: Date.now() / 1000 }) };
  else if (url.startsWith('/api/git/cheshmeh/conflict')) res = { path: 'web/x.ts', code: 'UU', exists: true, binary: false, big: false, merging: true,
    text: 'a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> origin/main\nb\n<<<<<<< HEAD\nm2\n=======\nt2\n>>>>>>> origin/main\n' };
  else if (/^\/api\/git\/cheshmeh\/(resolve|merge-abort)$/.test(url)) res = { status: Object.assign({}, gitStatus, { conflicts: 0, merging: true,
    files: gitStatus.files.map((f) => Object.assign({}, f, f.conflict ? { x: 'M', y: ' ', conflict: false } : {})) }) };
  else if (url.startsWith('/api/git/cheshmeh/status')) res = gitStatus;
  else if (url.startsWith('/api/pc/webruns/')) res = global.fakeWebRuns || { runs: [] };
  else if (url.startsWith('/api/color/')) res = { color: body.color };
  else if (url.startsWith('/api/title/')) res = { title: body.title };
  else if (url.startsWith('/api/group/')) {
    res = { group: (body.group || '').trim() };
    state.projects.forEach((p) => { if (p.name === decodeURIComponent(url.slice(11))) p.group = res.group; });
  }
  else if (url.startsWith('/api/starter/')) res = { starter: (body.text || '').trim() };
  else if (url.startsWith('/api/git-summary')) res = { summary: { cheshmeh: { changes: 3, ahead: 1, behind: 2, conflicts: 0, repos: 2, branch: 'main', branches: 1, repo: null, where: 'local' }, shop: { changes: 0, ahead: 0, behind: 0, conflicts: 0, repos: 1, branch: 'dev', branches: 1, repo: '', where: 'server' } } };
  else if (url === '/api/connection') res = { user: 'esi', host: 'h', port: '225', key: '', keys: [{ path: '/home/me/.ssh/id_ed25519', type: 'ed25519', comment: 'me' }], autostart: true, daemon: true,
    browsers: [{ id: 'chrome', name: 'Google Chrome' }, { id: 'firefox', name: 'Firefox' }] };
  else if (url === '/api/prereqs' && method === 'GET') res = { items: [{ name: 'mutagen', ok: true, version: '0.18', why: 'sync', sudo: false }, { name: 'jq', ok: false, version: '', why: 'scripts', sudo: false }], docker: false, wsl: false, sudoWithoutPassword: false };
  else if (url.startsWith('/api/prereqs/')) res = { ok: true };
  else if (url.startsWith('/api/move/')) res = { ok: true };
  else if (url === '/api/sync/cheshmeh/local-only') res = { ok: true };
  else if (url === '/api/sync/cheshmeh/approve') { res = { ok: true }; guardAlert = null; }
  else if (url === '/api/sync/cheshmeh/merge-copy') res = mergeAnswer;
  else if (url === '/api/sync/cheshmeh/live') res = { job: liveJob };
  else if (url === '/api/sync/cheshmeh/kept') res = { items: keptItems };
  else if (url === '/api/sync/cheshmeh/kept-delete') { keptItems = keptItems.filter((x) => x.name !== body.name); res = { ok: true }; }
  else if (url === '/api/sync/cheshmeh/computers') res = compAnswer || { base: '~/cheshmeh', here: '~/cheshmeh@laptop', folders: [
    { folder: '~/cheshmeh@laptop', copy: 'laptop', mine: true, who: [{ name: 'laptop', here: true, online: true, sync: { state: 'ok', label: 'in sync', conflicts: 0 } }],
      repos: [{ repo: '.', branch: 'main', head: 'aaaaaaa1', subject: 'mine', when: 1, dirty: 0, ahead: 0, behind: 0 }] },
    { folder: '~/cheshmeh@desk', copy: 'desk', mine: false, who: [{ name: 'desk', dev: 'd2', online: false, seen: 1, sync: { state: 'ok', label: 'in sync', conflicts: 2 } }],
      repos: [{ repo: '.', branch: 'main', head: 'bbbbbbb2', subject: 'desk work', when: 1, dirty: 1, ahead: 1, behind: 0 }] }] };
  else if (url === '/api/sync/cheshmeh/details') res = { guard: guardAlert, name: 'cheshmeh', state: syncPaused ? 'paused' : 'ok', label: syncPaused ? 'paused' : 'in sync', status: 'watching', paused: syncPaused, local: '/l/cheshmeh', remote: '/home/esi/cheshmeh',
    server: 'esi@h', error: '', cycles: 3, ignores: ['node_modules'], defaultIgnores: ['node_modules', 'dist'], git: true, progress: null,
    mode: '', conflictMode: '',
    conflicts: [{ path: 'web/app.ts', local: [{ path: 'web/app.ts', was: 'file', now: 'file' }], server: [{ path: 'web/app.ts', was: 'file', now: 'deleted' }] }] };
  else if (url === '/api/sync/cheshmeh/mode') res = { ok: true, mode: body.mode };
  else if (/^\/api\/sync\/[^/]+\/activity$/.test(url)) res = { name: 'shop', status: 'staging', progress: { files: 1, totalFiles: 3, percent: 30, bytes: 0, totalBytes: 0 },
    now: [{ dir: 'down', path: 'web/big.bin', got: 1024, size: 4096, files: 1, totalFiles: 3 }],
    recent: [{ dir: 'down', path: 'web/big.bin', size: 4096 }, { dir: 'up', path: 'api/main.go', size: 10 }], problems: [{ where: 'server', path: 'docker/data/main-db', error: 'permission denied' }], conflicts: 2 };
  else if (url === '/api/sync/cheshmeh/resolve') res = { ok: true };
  else if (url === '/api/sync/cheshmeh/ignores') res = { ok: true, ignores: body.ignores, deleted: body.delete && body.delete.server ? { server: { deleted: 1, errors: [] } } : {} };
  else if (url === '/api/sync/cheshmeh/ignores/preview') res = { added: ['*.log', '/tmp', 'dist'],
    server: { items: [{ path: 'web/dist', dir: true, size: 2048 }], total: 2048, truncated: false }, local: { items: [], total: 0, truncated: false } };
  else if (url === '/api/server-folders') res = { folders: [{ path: '/home/esi/shop', name: 'shop', git: 'repo', mtime: 1, project: '' }, { path: '/home/esi/cheshmeh', name: 'cheshmeh', git: 'repos inside', mtime: 2, project: 'cheshmeh' }] };
  else if (url === '/api/add-project') res = { ok: true, project: 'shop' };
  else if (url === '/api/copy-from' && method === 'GET') res = { devices: [{ id: 'd1', name: 'desk', projects: [
    { name: 'cheshmeh', remote: '/home/esi/cheshmeh', here: 'cheshmeh', starter: true, title: '', color: '#aa3300', commands: 2 },
    { name: 'blog', remote: '~/blog', here: '', starter: true, title: '', color: '', commands: 0 }] }] };
  else if (url === '/api/copy-from') res = { done: { starter: 1, commands: 2 } };
  else if (url.startsWith('/api/shared-ignores')) res = { ignores: url.indexOf('shop') >= 0 ? ['node_modules', '/vendor'] : null };
  else if (url.startsWith('/api/server-gitignore')) res = { entries: ['node_modules', '/dist', '*.pyc'], files: ['.gitignore'] };
  else if (url.startsWith('/api/update') && method === 'GET') res = { current: '9', latest: '10.0.0', available: true, notes: '## Changes\n- faster', url: 'https://x' };
  else if (url === '/api/update' && method === 'POST') res = { ok: true, version: '10.0.0' };
  else if (url.startsWith('/api/activity')) res = { items: [
    { t: Date.now() / 1000, kind: 'prompt', model: 'test-model', project: 'cheshmeh', text: 'باگ پرداخت را درست کن', session: '11111111-2222-3333-4444-555555555555' },
    { t: Date.now() / 1000 - 60, kind: 'run-exit', project: 'cheshmeh', text: 'web', code: 1, seconds: 12.5, cmdId: 'c1' },
    { t: Date.now() / 1000 - 86400 * 3, kind: 'git-commit', project: 'cheshmeh', text: 'payment bug', repo: 'cheshmeh-api-service' }] };
  else if (url.startsWith('/api/docker-summary')) res = dockerSummary;
  else if (url === '/api/docker/cheshmeh') res = { containers, error: '' };
  else if (url === '/api/tunnels') res = { tunnels };
  else if (url.startsWith('/api/tunnels/cheshmeh/')) { tunnels = tunnels.map((t) => Object.assign({}, t, { on: body.on, state: body.on ? 'connecting' : 'off' })); res = { tunnels }; }
  else if (url === '/api/tunnels/cheshmeh') { tunnels = body.tunnels.map((t) => Object.assign({ project: 'cheshmeh', state: 'connecting', error: '' }, t, { id: t.id || 'n' + t.remotePort })); res = { tunnels }; }
  else if (url.startsWith('/api/ai-status/')) res = { state: 'connected', provider: '9Router', model: 'test-model', ms: 42, limits: { secondary: { usedPercent: url.endsWith("/local") ? 0 : 13, windowDurationMins: 10080, resetsAt: now + 86400 } } };
  else if (url === '/api/usage') res = usage;
  else if (url === '/api/admin-usage') res = adminUsage;
  else if (url === '/api/codex-version') res = body.action === 'update' ? { version: body.version, updated: true } :
    { version: '0.169.0', managed: true, available: body.action === 'check', latest: '0.177.4' };
  else if (url === '/api/codex-shared-login') res = body ? { state: 'pending', code: 'ABCD-12345' } : { state: 'login' };
  else if (url === '/api/shared-login' && global.sharedLoginErr) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: global.sharedLoginErr }) });
  else if (url === '/api/shared-login' && body && body.use) res = { on: true, by: '', admin: true, own: 'live', pref: body.use, using: body.use === 'own' ? 'own' : 'shared' };
  else if (url === '/api/shared-login') res = Object.assign({ on: !!(body && body.token), by: 'esi', at: 1, admin: true }, global.sharedLogin || {});
  else if (url.startsWith('/api/git/cheshmeh/diff')) res = { diff: '@@ -1 +1 @@\n-a\n+b' };
  else if (url === '/api/git/cheshmeh/discard') res = { status: gitStatus };
  else if (url.startsWith('/api/git/cheshmeh/commit')) res = { output: 'ok', status: Object.assign({}, gitStatus, { files: [gitStatus.files[1]], ahead: 1 }) };
  else if (url.startsWith('/api/fs/cheshmeh/list')) {
    const p = decodeURIComponent(url.split('path=')[1] || '');
    res = fsTree[p] ? { path: p, entries: fsTree[p], more: false, where: 'local' } : null;
    if (!res) return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({ error: 'not a folder' }) });
  }
  else if (url.startsWith('/api/fs/cheshmeh/upload')) {
    if (body && body.name === 'bad.bin') return Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({ error: 'folder not found' }) });
    res = { path: 'x', size: body.size };
  }
  else if (url === '/api/fs/cheshmeh/write') res = { mtime: 2, size: (body.text || '').length };
  else if (url.startsWith('/api/fs/cheshmeh/read')) {
    const p = decodeURIComponent(url.split('path=')[1] || '');
    res = p.endsWith('.png') ? { path: p, size: 9, image: 'data:image/png;base64,AA==' } : { path: p, size: 12, text: 'line one\nسلام\n' };
  }
  else if (url === '/api/files/cheshmeh' || url === '/api/files/cheshmeh?fresh=1') res = { files: ['README.md', 'cheshmeh-web-app/', 'cheshmeh-web-app/api/', 'cheshmeh-web-app/api/main.go', 'cheshmeh-web-app/web/x.ts'] };
  else if (url === '/api/tasks') res = tasksOp(method === 'POST' ? body : null);
  else if (url === '/api/pc' && method === 'POST') { fakePc.posts.push(body); Object.assign(fakePc.me.config, body); res = fakePc.me; }
  else if (url === '/api/pc') res = fakePc.me;
  else if (url === '/api/pc/devices' || url === '/api/pc/devices/fresh') { fakePc.devUrl = url; res = fakePc.devs; }
  else if (url === '/api/pc/builds') { fakePc.devs.builds[body.project] = body.on; res = fakePc.devs; }
  else if (url === '/api/pc/default') { fakePc.devs['default'] = body.dev; res = fakePc.devs; }
  else if (url === '/api/pc/asks') res = fakePc.asks;
  else if (url === '/api/pc/net') res = fakePc.net;
  else if (url === '/api/account/share/asks') res = { asks: fakePc.guestAsks || [], now: Date.now() / 1000 };
  else if (url === '/api/account/share/answer') { fakePc.guestAnswer = body; fakePc.guestAsks = []; res = { ok: true, answer: body.answer }; }
  else if (url === '/api/pc/remote-asks') res = fakePc.remote || { asks: [], online: 1, now: Date.now() / 1000 };
  else if (url === '/api/pc/remote-answer') { fakePc.remoteAnswers = (fakePc.remoteAnswers || []).concat([body]); fakePc.remote = { asks: [], online: 1 }; res = { ok: true }; }
  else if (url === '/api/pc/speed') res = { down: 87.5, up: 21.3, rtt: 34 };
  else if (url.startsWith('/api/chat-search')) { fakePc.searched = url; res = { hits: [
    { project: 'cheshmeh', dir: '-home-esi-cheshmeh', id: CONV_OLD, title: 'Old work', snippet: '…the Refund button was broken', who: 'assistant', mtime: Date.now() / 1000 - 7200 },
    { project: '', dir: '-elsewhere', id: 'cccc', title: 'x', snippet: 'refund elsewhere', who: 'user', mtime: 1 }] }; }
  else if (url === '/api/prompts' && method === 'GET') res = fakePc.prompts || { rev: 3, prompts: [
    { id: 'aaaaaaaa', name: 'tests', text: 'Write tests and run them.', project: '' },
    { id: 'bbbbbbbb', name: 'deploy', text: 'Deploy shop.', project: 'shop' }] };
  else if (url === '/api/prompts' && method === 'POST') { fakePc.promptsSaved = body; res = { rev: body.rev + 1, prompts: body.prompts }; }
  else if (url === '/api/setup-check' && method === 'GET') res = { items: [
    { id: 'server', ok: true, title: 'Server connection', detail: 'esi@h port 225', fix: 'connection' },
    { id: 'login', ok: false, title: 'Claude signed in on the server', detail: 'not signed in yet', fix: 'login' },
    { id: 'sshfs', ok: false, optional: true, title: 'sshfs on the server (Local only projects)', detail: 'not yet', fix: 'sshfs' }] };
  else if (url === '/api/setup-check/sshfs') { fakePc.sshfsFetched = true; res = { ok: true }; }
  else if (url === '/api/pc/access') res = fakePc.access || { mfa: false, unlocks: [], terms: [], runs: [], log: [], now: Date.now() / 1000 };
  else if (url === '/api/pc/mfa') { fakePc.mfa = body; res = Object.assign({}, fakePc.access, { mfa: false, devices: [], unlocks: [], terms: [] }); }
  else if (url === '/api/pc/disconnect') { fakePc.disconnected = body.id; res = Object.assign({}, fakePc.access, { unlocks: [], terms: [] }); }
  else if (url === '/api/pc/unlock') { fakePc.unlocked = body; res = { unlocked: { [body.dev]: Date.now() / 1000 + 3600 } }; }
  else if (url === '/api/pc/remote-run') { fakePc.remoteRun = body; res = { name: 'run-' + body.id, dev: 'a1b2c3d4e5f6' }; }
  else if (url === '/api/pc/remote-log') res = { name: body.name, state: 'running', code: null, url: 'http://localhost:4300', out: 'compiled ok' };
  else if (url === '/api/pc/remote-stop') { fakePc.remoteStopped = body; res = { ok: true }; }
  else if (url === '/api/pc/pair') res = { code: 'C0de_' + 'x'.repeat(28), until: Date.now() / 1000 + 600 };
  else if (url === '/api/pc/bgstop') { fakePc.stopped = body.name; res = { bg: [] }; }
  else if (url.startsWith('/api/pc/bglog/')) res = { name: 'web', state: 'running', url: 'http://localhost:8050', out: 'compiled' };
  else if (url === '/api/pc/local') { fakePc.local = body; res = { project: { name: body.name || 'mine', local: body.local, remote: '~/.simab-mnt/mine' }, mount: 'ok' }; }
  else if (url === '/api/pc/answer') { fakePc.answers.push(body); fakePc.asks.asks = []; res = { ok: true }; }
  else if (url.startsWith('/api/pc/run/')) res = { id: 'r1', state: 'running', project: 'cheshmeh', cmd: 'npm run build', out: 'building…', start: 1, code: null };
  else if (url === '/api/tabs' || url === '/api/tabs?vis=1') res = fakeTabs;
  else if (url.startsWith('/api/server-stats')) res = Object.assign({ cpu: 92.4, cores: 8, load: [7.1, 5, 3], memTotal: 16e9, memUsed: 12.4e9, swapTotal: 0, swapUsed: 0,
    diskTotal: 500e9, diskUsed: 120e9, diskFree: 380e9, diskPath: '/home/esi' }, url.indexOf('top=1') > 0 ? {
    topCpu: [{ pid: 1, user: 'esi', cpu: 180.5, mem: 2, rss: 800e6, name: 'node' }], topMem: [{ pid: 2, user: 'esi', cpu: 3, mem: 30, rss: 4.8e9, name: 'postgres' }] } : {});
  else if (url === '/api/codex-sessions') res = { sessions: codexSessions };
  else if (url.startsWith('/api/chat-presence')) res = { sessions: peerChats };
  else if (url.startsWith('/api/claude-running/stop')) { const k = body.project || ''; fakeRunning[k] = (fakeRunning[k] || []).filter((x) => x.pid !== body.pid); res = { ok: true, running: fakeRunning[k] }; }
  else if (url.startsWith('/api/claude-running')) res = { projects: fakeRunning, t: 0 };
  else if (url.startsWith('/api/claude-sessions/cheshmeh')) res = { sessions: [
    { id: CONV_VS, mtime: Date.now() / 1000, title: 'Fix the payment page', first: 'fix it', last: '', prompts: 4 },
    { id: CONV_OLD, mtime: Date.now() / 1000 - 9000, title: 'Old work', first: 'x', last: '', prompts: 2 }].concat(extraSessions) };
  else if (url.startsWith('/api/git/cheshmeh/log')) res = { upstream: 'origin/main', ahead: 1, behind: 1, commits: [
    { hash: 'b'.repeat(40), short: 'bbbbbbb', author: 'Sara', date: Date.now() / 1000 - 120, refs: ['origin/main'], merge: false, subject: 'from GitHub', state: 'pull' },
    { hash: 'a'.repeat(40), short: 'aaaaaaa', author: 'Me', date: Date.now() / 1000 - 600, refs: ['HEAD -> main'], merge: false, subject: 'my change', state: 'push' },
    { hash: 'c'.repeat(40), short: 'ccccccc', author: 'Me', date: Date.now() / 1000 - 86400 * 3, refs: [], merge: false, subject: 'old', state: 'synced' }] };
  else if (url.startsWith('/api/git/cheshmeh/show')) res = { diff: 'commit ' + 'a'.repeat(40) + '\n+added line' };
  else if (url === '/api/git/cheshmeh/untrack') res = { status: Object.assign({}, gitStatus, { files: gitStatus.files.filter((f) => !f.ignored) }) };
  else if (url.startsWith('/api/browse')) {
    const p = decodeURIComponent(url.split('path=')[1] || '~');
    const tree = { '/home/esi': ['work', 'cheshmeh'], '/home/esi/work': ['old-app'], '/home/esi/work/old-app': [] };
    const path = p === '~' ? '/home/esi' : p;
    res = { path, parent: path === '/' ? '' : path.replace(/\/[^/]+$/, '') || '/', home: '/home/esi', git: false,
      dirs: (tree[path] || []).map((n) => ({ name: n, git: '', hidden: false })) };
  }
  else if (url === '/api/sync/cheshmeh/resume' && resumeError) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: resumeError }) });
  else if (url.startsWith('/api/git/shop/branches')) res = { current: 'dev', local: [{ name: 'dev', date: 0, subject: 'wip', upstream: 'origin/dev' }, { name: 'main', date: 0, subject: 'release' }],
    remote: [{ name: 'origin/dev', local: true }, { name: 'origin/feature/pay', date: 0, subject: 'payments', local: false }] };
  else if (url === '/api/git/shop/switch') {
    if (!body.stash && body.branch === 'origin/feature/pay') return Promise.resolve({ ok: false, status: 409, json: () => Promise.resolve({ error: 'Your uncommitted changes would be overwritten by this branch.' }) });
    res = { output: '', status: Object.assign({}, gitStatus, { branch: body.create ? body.branch : body.branch.replace(/^origin\//, '') }) };
  }
  else if (/^\/api\/sessions\/[^/]+\/win$/.test(url)) { const id = url.split('/')[3]; winOf[id] = body.win; res = { id, title: 'moved ' + id, alive: true, exitCode: null, url: '', win: body.win, moved: 1e12, spec: { kind: 'shell', project: '', where: 'local' } }; }
  else if (url === '/api/agents' && method === 'GET') res = { agents: global.fakeAgents };
  else if (url === '/api/agents' && method === 'POST') {
    if (body.op === 'connect') global.fakeAgents.forEach((a) => { if (a.id === body.id) a.on = true; });
    res = { agents: global.fakeAgents, probe: { ok: true } };
  }
  else if (url === '/api/sessions' && method === 'POST') {
    res = { id: 's' + (++seq), title: body.kind + ' ' + (body.project || 'home'), alive: true, exitCode: null, url: '',
      spec: Object.assign({ kind: body.kind, project: body.project || '', where: body.where || 'local', cmdId: body.cmdId || '' }, body.resume ? { resume: body.resume } : {},
        body.agent ? { agent: body.agent, agentName: body.agentName } : {},
        body.relay ? { relay: body.relay } : {}, body.parentRelay ? { parentRelay: body.parentRelay } : {}) };
  }
  if (url === '/api/projects' && global.holdProjects) {     // a slow refresh: answers when the test says so
    const snap = JSON.parse(JSON.stringify(res));
    return new Promise((r) => { global.holdProjects = () => r({ ok: true, json: () => Promise.resolve(snap) }); });
  }
  return Promise.resolve({ ok: true, json: () => Promise.resolve(res) });
};

const tick = () => new Promise((r) => setTimeout(r, 0));
const S_tabsCount = () => global.SW.S.tabs.length;
// the sidebar's ⟲ button calls the API (like the periodic refreshes do)
const refreshFromOutside = async () => { document.body.querySelector('#btn-history').click(); await settle(); document.body.querySelector('#modal-root').replaceChildren(); };
async function settle() { for (let i = 0; i < 8; i++) await tick(); }
const q = (sel, root) => (root || document.body).querySelectorAll(sel);
const byText = (sel, text) => q(sel).find((e) => e.textContent.trim() === text);

require(path.join(ROOT, 'gui/static/sounds.js'));
// the page is still loading its other scripts (a slow files.js): app.js must not start before they ran
let domReady = null;
document.readyState = 'loading';
const docAdd = document.addEventListener.bind(document);
document.addEventListener = (t, fn, c) => { if (t === 'DOMContentLoaded') domReady = fn; else docAdd(t, fn, c); };
require(path.join(ROOT, 'gui/static/app.js'));
function loadRest() {
  global.SW && require(path.join(ROOT, 'gui/static/chat.js'));
  global.SW && require(path.join(ROOT, 'gui/static/files.js'));
  global.SW && require(path.join(ROOT, 'gui/static/tasks.js'));
  localStorage.setItem('sw-setup-ok', '1');           // no setup dialog popping up by itself during the tests
  global.SW && require(path.join(ROOT, 'gui/static/computers.js'));
  global.SW && require(path.join(ROOT, 'gui/static/prompts.js'));
  global.SW && require(path.join(ROOT, 'gui/static/agents.js'));
  document.readyState = 'interactive';
  window.documentPictureInPicture = {};
  domReady();
}
const freshMarks = () => global.SWComputers && global.SWComputers._fresh(true);      // as after the first answer

const tests = {
  async 'floating tabs pin a single Linux popup on the current monitor'() {
    await settle();
    const old = [navigator.platform, global.screen, window.open, SW.S.web];
    let cleanup, count = 0, focused = 0, features, refresh;
    const saved = SW.S.tabs;
    SW.S.tabs = ['First', 'Second'].map(title => ({ info: { title, spec: { kind: 'terminal' } }, el: new Element('div') }));
    const doc = { head: new Element('head'), body: new Element('body') };
    try {
      navigator.platform = 'Linux x86_64';
      SW.S.web = false;
      global.screen = { availLeft: 1920, availTop: 0, availWidth: 1920, availHeight: 1080 };
      window.open = (url, name, options) => {
        count++; features = options;
        return { document: doc, focus() { focused++; }, addEventListener(k, fn) { cleanup = fn; },
          setInterval(fn) { refresh = fn; }, clearInterval() {} };
      };
      const btn = document.body.querySelector('#btn-float-tabs');
      btn.click();
      await settle();
      assert.ok(features.includes('left=3450,top=580'));
      assert.match(calls.find(c => c.url === '/api/float-tabs').body.marker, /^[a-f0-9]{32}$/);
      assert.strictEqual(doc.title, 'Workspace tabs');
      assert.strictEqual(doc.body.querySelector('strong').textContent, 'Second');
      const dismiss = doc.body.querySelector('header').querySelectorAll('button').at(-1);
      assert.strictEqual(dismiss.title, 'Hide chat');
      dismiss.click();
      await new Promise(resolve => setTimeout(resolve, 160));
      await settle();
      assert.ok(doc.body.classList.contains('rail-panel'));
      assert.ok(doc.body.classList.contains('leaving'), 'retain exit style until hidden');
      const collapse = calls.find(c => c.url === '/api/float-tabs' && c.body.action === 'collapse');
      assert.strictEqual(collapse.body.marker, calls.find(c => c.url === '/api/float-tabs').body.marker);
      SW.S.tabs.shift();
      refresh();
      await settle();
      const updates = calls.filter(c => c.url === '/api/float-tabs' && c.body.action === 'update');
      assert.deepStrictEqual(updates.at(-1).body.rows.map(r => r.slice(0, 4)), [[2, 'Second', 'terminal', true]]);
      SW.S.tabs[0].busy = true;
      refresh();
      await settle();
      const latest = () => calls.filter(c => c.url === '/api/float-tabs' && c.body.action === 'update').at(-1).body.rows.map(r => r.slice(0, 4));
      assert.deepStrictEqual(latest(), [[2, 'Second', 'Working', true]]);
      SW.S.tabs[0].busy = false;
      SW.S.tabs[0].el.classList.add('done');
      refresh();
      await settle();
      assert.deepStrictEqual(latest(), [[2, 'Second', 'Done', true]]);
      const height = () => calls.filter(c => c.url === '/api/float-tabs' && c.body.action === 'update').at(-1).body.rows[0][4].panelHeight;
      doc.body.querySelector('.bar').querySelector('button').click();
      await settle();
      assert.ok(height() >= 150 && height() < 230);
      assert.ok(doc.body.querySelector('.item').querySelector('i'));
      doc.body.querySelector('.item').click();
      await settle();
      assert.strictEqual(height(), undefined);
      btn.click();
      assert.strictEqual(count, 1);
      assert.strictEqual(focused, 1);
    } finally {
      SW.S.tabs = saved;
      [navigator.platform, global.screen, window.open, SW.S.web] = old;
      if (cleanup) cleanup();
    }
  },
  async 'floating tabs mirror real question choices, custom answers and expiration'() {
    await settle();
    const S = SW.S, saved = S.tabs, body = new Element('body');
    const originalText = document.createTextNode, dock = SW.dockApproval;
    let refresh, cleanup, result;
    window.documentPictureInPicture = { requestWindow: async () => ({
      document: { body, head: new Element('head') },
      addEventListener(k, fn) { cleanup = fn; }, setInterval(fn) { refresh = fn; }, clearInterval() {}
    }) };
    try {
      document.createTextNode = text => { const el = new Element('div'); el.append(text); return el.firstChild; };
      SW.dockApproval = () => {};
      const tab = { codex: true, info: { title: 'A', spec: { kind: 'chat' } }, el: new Element('div'),
        msgs: new Element('div'), ta: new Element('textarea'), attachments: [], submit() {}, perms: {},
        add(card) { this.msgs.append(card); },
        answer(id, allow, always, message, payload) { result = [id, payload]; delete this.perms[id]; } };
      S.tabs = [tab];
      document.body.querySelector('#btn-float-tabs').click();
      await settle();
      SWChat.ChatTab.prototype.questionCard.call(tab, 'req', { questions: [
        { id: 'one', question: 'کدام؟', options: [{ label: 'اول' }] },
        { id: 'two', question: 'توضیح؟', options: [] }
      ] });
      refresh();
      tab.perms.req.querySelectorAll('.q-other').forEach(el => {
        el.dispatchEvent = event => el.dispatch(event.type);
      });
      const panel = body.querySelector('.questions');
      assert.ok(!panel.hidden && panel.textContent.includes('کدام؟'));
      assert.ok(body.querySelector('footer').hidden);
      const option = panel.querySelector('.q-opt');
      option.click();
      const custom = panel.querySelectorAll('.q-other')[1];
      assert.ok(!custom.closest('.hidden'));
      custom.value = 'پاسخ';
      custom.dispatch('input');
      refresh();
      assert.strictEqual(panel.querySelectorAll('.q-other')[1], custom);
      panel.querySelector('.q-next').click();
      assert.ok(panel.querySelector('.q-review').textContent.includes('پاسخ'));
      panel.querySelector('.q-next').click();
      assert.deepStrictEqual(result, ['req', { answers: { one: 'اول', two: 'پاسخ' }, byQuestionId: true }]);
      assert.ok(panel.hidden && !body.querySelector('footer').hidden);
      assert.ok(tab.msgs.querySelector('.q-card'));
      result = null;
      option.click();
      assert.strictEqual(result, null);
    } finally {
      if (cleanup) cleanup();
      document.createTextNode = originalText;
      SW.dockApproval = dock;
      S.tabs = saved;
      delete window.documentPictureInPicture;
    }
  },
  async 'floating tabs track attention and send only to selected chat'() {
    await settle();
    const S = SW.S, saved = S.tabs, body = new Element('body');
    let refresh, sent, cleanup;
    const fake = { document: { body, head: new Element('head') },
      addEventListener(k, fn) { cleanup = fn; }, setInterval(fn) { refresh = fn; return 1; },
      clearInterval() { refresh = null; } };
    window.documentPictureInPicture = { requestWindow: async () => fake };
    try {
      S.tabs = ['One', 'Two'].map(title => ({ info: { title, spec: { kind: 'chat' } },
        el: new Element('div'), msgs: new Element('div'), ta: new Element('textarea'),
        attachments: [], submit() { sent = [title, this.ta.value]; } }));
      S.tabs[1].perms = { pending: true };
      S.tabs[1].ta.value = 'hello';
      const group = new Element('div'), tool = new Element('div'), md = new Element('div');
      group.className = 'amsg';
      tool.className = 'tool-card';
      tool.textContent = 'private tool output';
      md.className = 'md';
      md.textContent = 'پاسخ کوتاه';
      group.append(tool, md);
      const mine = new Element('div'), original = new Element('div');
      mine.className = 'umsg';
      original.className = 'ubody';
      original.textContent = 'تصویر data:image/png;base64,' + 'Q'.repeat(5000);
      mine.append(original);
      S.tabs[1].msgs.append(mine, group);
      document.body.querySelector('#btn-float-tabs').click();
      await settle();
      const second = body.querySelector('nav').querySelectorAll('button')[1];
      assert.ok(second.textContent.includes('Attention'));
      second.click();
      const log = body.querySelector('section');
      assert.strictEqual(log.children[0].textContent, 'تصویر [Attachment]');
      assert.strictEqual(log.children[1].textContent, 'پاسخ کوتاه');
      const first = log.children[0];
      md.textContent += ' جدید';
      refresh();
      assert.strictEqual(log.children[0], first);
      assert.strictEqual(log.children[1].textContent, 'پاسخ کوتاه جدید');
      const thumbs = new Element('div'), image = new Element('img');
      thumbs.className = 'uthumbs';
      image.setAttribute('src', 'data:image/png;base64,AAAA');
      thumbs.append(image);
      mine.append(thumbs);
      refresh();
      const thumb = log.querySelector('.gallery');
      assert.strictEqual(thumb.querySelector('img').getAttribute('src'), image.getAttribute('src'));
      assert.ok(!log.textContent.includes('Image attached'));
      thumb.querySelector('button').click();
      const viewer = body.querySelector('.photo-view');
      assert.ok(!viewer.hidden);
      assert.strictEqual(viewer.querySelector('img').getAttribute('src'), image.getAttribute('src'));
      viewer.click();
      assert.ok(viewer.hidden);
      original.remove();
      const other = new Element('img');
      other.setAttribute('src', 'data:image/webp;base64,BBBB');
      thumbs.append(other);
      refresh();
      assert.strictEqual(log.children[0].querySelectorAll('img').length, 2);
      const gallery = log.querySelector('.gallery');
      refresh();
      assert.strictEqual(log.querySelector('.gallery'), gallery);
      gallery.querySelectorAll('button')[1].click();
      assert.strictEqual(viewer.querySelector('img').getAttribute('src'), other.getAttribute('src'));
      viewer.dispatch('keydown', { key: 'Escape' });
      assert.ok(viewer.hidden);
      body.querySelector('footer').querySelector('button').click();
      assert.deepStrictEqual(sent, ['Two', 'hello']);
      const active = S.tabs[1];
      active.info.spec.project = 'project-2';
      active.busy = true;
      active.turnStart = Date.now() - 13000;
      active.ctxEl = { textContent: '44%' };
      active.floatChanges = { files: ['demo.js'], diff: '-old\n+new' };
      let stopped = false;
      active.interrupt = () => { stopped = true; };
      active.perms = {};
      refresh();
      const bar = body.querySelector('.bar');
      assert.match(bar.textContent, /44%/);
      bar.querySelector('.stop').click();
      assert.ok(stopped);
      bar.querySelectorAll('button').find(b => b.textContent === 'Diff').click();
      const board = body.querySelector('.board');
      assert.match(board.textContent, /demo.js/);
      assert.strictEqual(board.querySelector('.add').textContent, '+new');
      board.querySelector('button').click();
      bar.querySelector('button').click();
      assert.match(board.textContent, /project-2/);
      assert.strictEqual(board.querySelectorAll('.item').length, 2);
      const card = board.querySelectorAll('.item')[1];
      active.turnStart -= 10000;
      refresh();
      assert.strictEqual(board.querySelectorAll('.item')[1], card);
      assert.match(card.querySelector('.elapsed').textContent, /^0:2/);
      card.click();
      assert.ok(board.hidden);
      active.addFiles = items => { active.attachments.push(...items); };
      active.renderAttach = () => {};
      body.dispatch('drop', { dataTransfer: { files: [{ name: 'a.txt' }] } });
      refresh();
      assert.ok(body.querySelector('.files').textContent.includes('a.txt'));
      body.querySelector('.files').querySelector('button').click();
      assert.strictEqual(active.attachments.length, 0);
      S.tabs.pop();
      refresh();
      assert.strictEqual(body.querySelector('textarea').value, '');
      cleanup();
      assert.strictEqual(refresh, null);
    } finally { S.tabs = saved; delete window.documentPictureInPicture; }
  },
  'local paths: ~ shown as the real folder (Windows and Linux)'() {
    const S = global.SW.S, old = S.home;
    S.home = 'C:\\Users\\me';
    assert.strictEqual(global.SW.fullLocal('~/shop'), 'C:\\Users\\me\\shop');
    assert.strictEqual(global.SW.fullLocal('~'), 'C:\\Users\\me');
    assert.strictEqual(global.SW.fullLocal('D:/work/x'), 'D:\\work\\x');
    S.home = '/home/me';
    assert.strictEqual(global.SW.fullLocal('~/a/b'), '/home/me/a/b');
    S.home = old;
  },

  async 'project menu: copy the server path (~ in full) and the local path'() {
    await settle();
    const SW = global.SW;
    const copied = [];
    navigator.clipboard.writeText = (t) => { copied.push(t); return Promise.resolve(); };
    q('.act.more')[0].click();
    q('button').find((b) => b.textContent.trim().indexOf('Copy server path') === 0).click(); await settle();
    q('.act.more')[0].click();
    q('button').find((b) => b.textContent.trim().indexOf('Copy local path') === 0).click(); await settle();
    assert.deepStrictEqual(copied, ['/home/esi/cheshmeh', '/l/cheshmeh']);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'project menu: starter message for new Claude chats'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.act.more')[0].click();
    q('button').find((b) => b.textContent.trim().indexOf('Starter message…') === 0).click(); await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Starter message — cheshmeh/);
    const ta = modal.querySelector('textarea');
    ta.value = '  Read the memory files first.  ';
    q('.btn.primary', modal).pop().click(); await settle();
    const post = calls.filter((c) => c.url === '/api/starter/cheshmeh').pop();
    assert.deepStrictEqual(post.body, { text: '  Read the memory files first.  ' });
    assert.strictEqual(global.SW.project('cheshmeh').starter, 'Read the memory files first.');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'device-only project can save a starter without a remote'() {
    const p = global.SW.project('cheshmeh');
    const before = { ...p };
    try {
      Object.assign(p, { remote: '', deviceOnly: true, localExists: true });
      q('.act.more')[0].click();
      const button = q('button').find(b => b.textContent.startsWith('Starter message…'));
      assert.ok(!button.disabled);
      button.click();
      const modal = q('.modal').pop();
      modal.querySelector('textarea').value = 'Local instructions';
      q('.btn.primary', modal).pop().click();
      await settle();
      assert.strictEqual(p.starter, 'Local instructions');
    } finally {
      delete p.deviceOnly;
      Object.assign(p, before);
      document.body.querySelector('#modal-root').replaceChildren();
    }
  },

  async 'Local only confirms both paths before detaching the existing project'() {
    await settle();
    const url = '/api/sync/cheshmeh/local-only';
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find(b => b.textContent.startsWith('Switch to Local only…')).click();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Server folder kept separately/);
    assert.ok(!calls.some(c => c.url === url));
    q('.btn.primary', modal)[0].click(); await settle();
    assert.deepStrictEqual(calls.find(c => c.url === url).body, { local: '/l/cheshmeh', remote: '/home/esi/cheshmeh' });
  },

  async 'project menu: Open folder opens the local copy'() {
    await settle();
    q('.act.more')[0].click();
    const it = q('button').find((b) => b.textContent.trim().indexOf('Open folder') === 0);
    assert.ok(it, 'Open folder in the menu');
    if (!it.disabled) {
      it.click();
      await settle();
      assert.ok(calls.some((c) => c.method === 'POST' && /^\/api\/open-folder\//.test(c.url)));
    }
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'project menu: Sync to this computer downloads a project added on another device'() {
    await settle();
    q('.act.more')[0].click();
    assert.ok(!q('button').some((b) => b.textContent.indexOf('Sync to this computer') === 0), 'not for a synced project');
    document.body.querySelector('#menu-root').replaceChildren();
    q('.act.more')[1].click();
    const it = q('button').find((b) => b.textContent.indexOf('Sync to this computer') === 0);
    assert.ok(it, 'shown for a project with no copy here');
    it.click(); await settle();
    const modal = document.body.querySelector('#modal-root');
    const inp = q('input', modal).find((i) => i.value === '~/shop');
    assert.ok(inp, 'folder field, filled in');
    inp.value = '~/work/shop';
    q('.btn.primary', modal).pop().click(); await settle();
    const post = calls.filter((c) => c.url === '/api/add-project').pop();
    assert.deepStrictEqual(post.body, { mode: 'download', remote: '/srv/shop', name: 'shop', local: '~/work/shop', git: false, merge: false }, '.git is not synced by default');
    assert.strictEqual(modal.children.length, 0, 'closed after it started');
    document.body.querySelector('#menu-root').replaceChildren();
  },

  async 'boots, shows projects and status, no Persian in the UI'() {
    await settle();
    assert.strictEqual(q('.proj').length, 2);
    assert.match(document.body.querySelector('#st-ssh').className, /ok/);
    assert.ok(!/[؀-ۿ]/.test(document.body.textContent), 'English only');
    assert.strictEqual(document.body.querySelector('#empty').classList.contains('hidden'), false, 'empty state shown');
  },

  async 'Project cards open one at a time, Shift keeps others and filters combine with search'() {
    const expanded = () => q('.proj').filter(x => x.classList.contains('open')).length;
    q('.proj-head')[0].click();
    q('.proj-head')[1].click();
    assert.strictEqual(expanded(), 1);
    q('.proj-head')[0].dispatch('click', { shiftKey: true });
    assert.strictEqual(expanded(), 2);
    q('.pv-fold')[0].click();
    assert.strictEqual(expanded(), 0);
    q('.pv-tabs')[0].click();
    assert.strictEqual(q('.proj').length, 0);
    const input = document.body.querySelector('#proj-filter');
    input.value = 'cheshmeh'; input.dispatch('input');
    assert.strictEqual(q('.proj').length, 1);
    input.value = ''; input.dispatch('input');
    assert.strictEqual(q('.proj').length, 2);
  },

  async 'Card motion runs on toggles only and honors reduced motion'() {
    const proto = Object.getPrototypeOf(q('.proj')[0]);
    const oldMedia = window.matchMedia, oldAnimate = proto.animate;
    const motions = [];
    try {
      proto.animate = function (frames) { const anim = { frames }; motions.push(anim); return anim; };
      window.matchMedia = () => ({ matches: false });
      q('.proj-head')[0].click();
      assert.strictEqual(motions[0].frames[0].height, '0px');
      motions[0].onfinish();
      SW.renderProjects();
      assert.strictEqual(motions.length, 1);
      q('.proj-head')[0].click();
      assert.strictEqual(motions[1].frames[1].height, '0px');
      motions[1].onfinish();
      window.matchMedia = () => ({ matches: true });
      q('.proj-head')[0].click();
      q('.pv-fold')[0].click();
      assert.strictEqual(motions.length, 2);
    } finally { proto.animate = oldAnimate; window.matchMedia = oldMedia; }
  },

  async 'Project pins change only display order and stay scoped to search'() {
    const order = () => q('.proj').map(row => row.dataset.proj);
    const original = order();
    q('.proj-pin')[1].click();
    assert.deepStrictEqual(order(), [original[1], original[0]]);
    assert.deepStrictEqual(SW.S.projects.map(p => p.name), original);
    assert.ok(q('.proj')[0].classList.contains('is-pinned'));
    const input = document.body.querySelector('#proj-filter');
    input.value = original[0]; input.dispatch('input');
    assert.deepStrictEqual(order(), [original[0]]);
    input.value = ''; input.dispatch('input');
    assert.strictEqual(order()[0], original[1]);
    q('.proj-pin')[0].click();
    assert.deepStrictEqual(order(), original);
    assert.strictEqual(q('.proj-folder').length, 2);
    assert.ok(q('.project-terminal')[0].textContent.includes('Commands'));
  },

  async 'project actions open tabs; Terminal goes to the server'() {
    q('.proj-head')[0].dispatch('click');
    assert.deepStrictEqual(q('.act', q('.proj')[0]).map((b) => b.textContent.replace(/[0-9↑↓!✓⟳⏸✕?%]+$/, '')), ['Chat', 'Git', 'Sync', '⋯'], 'Chat, Git and Sync as buttons');
    q('.act.more')[0].click();
    q('button').find((b) => b.textContent.trim() === 'Server terminal').click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST').pop();
    assert.deepStrictEqual([post.body.kind, post.body.where, post.body.project], ['shell', 'server', 'cheshmeh']);
    assert.strictEqual(q('.tab').length, 1);
    assert.strictEqual(q('.proj.current')[0].dataset.proj, 'cheshmeh');
    assert.ok(document.body.querySelector('#empty').classList.contains('hidden'));
  },

  async 'run command opens a run tab'() {
    q('.cmd')[0].dispatch('click');
    await settle();
    const post = calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST').pop();
    assert.deepStrictEqual([post.body.kind, post.body.cmdId], ['run', 'c1']);
    assert.strictEqual(q('.tab').length, 2);
  },

  async 'split right makes two sections that fill the space'() {
    q('.gtools')[0].querySelectorAll('button')[0].click();     // split right
    await settle();
    assert.strictEqual(q('.group').length, 2);
    const cells = q('.cell');
    assert.strictEqual(cells.length, 2);
    cells.forEach((c) => assert.match(c.style.cssText, /^flex:500 1 0px$/));
  },

  async 'git panel lists changes, shows conflicts and commits the picked files'() {
    q('.act').find((b) => b.textContent.indexOf('Git') === 0).click();
    await settle();
    const modal = document.body.querySelector('.modal');
    assert.ok(modal, 'git dialog open');
    const repoBtns = q('.grepo', modal);
    assert.deepStrictEqual(repoBtns.map((b) => b.querySelector('.grepo-name').textContent), ['cheshmeh-api-service', 'cheshmeh-web-app']);
    assert.ok(repoBtns[1].classList.contains('on'), 'opens the repository that needs the most attention');
    assert.ok(repoBtns[1].classList.contains('s-err'), 'conflicts are red in the list');
    assert.strictEqual(q('.gfile', modal).length, 2);
    assert.match(q('.gbanner', modal)[0].textContent, /conflicts/);
    assert.match(q('.ghead', modal)[0].textContent, /↓2/);
    assert.ok(!q('.gsync-btn', modal).length, 'no Pull button while there are conflicts');
    q('.gfile', modal)[0].dispatch('click');
    await settle();
    assert.match(q('.gdiff', modal)[0].textContent, /\+b/);
    const boxes = q('.gfile', modal).map((f) => f.querySelector('input'));
    boxes[1].checked = false; boxes[1].dispatch('change');
    modal.querySelector('textarea').value = 'fix api';
    const commitBtn = q('.btn.primary', modal).pop();
    assert.strictEqual(commitBtn.textContent, 'Commit 1');
    commitBtn.click();
    await settle();
    const post = calls.filter((c) => c.url.endsWith('/commit')).pop();
    assert.deepStrictEqual(post.body, { repo: 'cheshmeh-web-app', where: 'local', message: 'fix api', files: ['api/main.go'] });
    assert.ok(calls.some((c) => c.url.indexOf('/diff?repo=cheshmeh-web-app&where=local&path=') > 0), 'diff asks the right repository');
    assert.strictEqual(q('.gfile', modal).length, 1);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'git panel: merge conflicts are resolved in place, like VS Code'() {
    const SW = global.window.SW;
    const segs = SW.parseConflicts('x\r\n<<<<<<< HEAD\r\nA\r\n||||||| base\r\nO\r\n=======\r\nB\r\n>>>>>>> br\r\ny');
    assert.strictEqual(segs.length, 3);
    assert.deepStrictEqual([segs[1].ours, segs[1].base, segs[1].theirs, segs[1].theirsLabel], [['A\r'], ['O\r'], ['B\r'], 'br']);
    segs[1].choice = 'both';
    assert.strictEqual(SW.mergeText(segs), 'x\r\nA\r\nB\r\ny', 'line endings kept');
    assert.strictEqual(SW.mergeText(SW.parseConflicts('<<<<<<< HEAD\nnever closed')), '<<<<<<< HEAD\nnever closed', 'broken markers left alone');
    q('.act').find((b) => b.textContent.indexOf('Git') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    q('button', q('.gbanner', modal)[0]).find((b) => b.textContent === 'Resolve').click(); await settle();
    const save = () => q('.gmsave', modal)[0];
    assert.ok(calls.some((c) => c.url.indexOf('/conflict?repo=cheshmeh-web-app&where=local&path=web%2Fx.ts') > 0));
    assert.match(q('.gdhead', modal)[0].textContent, /2 conflicts left/);
    assert.ok(save().disabled, 'cannot save before every conflict is picked');
    const link = (t) => q('a', modal).find((a) => a.textContent === t);
    link('Accept Current').click();
    assert.match(q('.gdhead', modal)[0].textContent, /1 conflict left/);
    link('Accept Both').click();
    assert.ok(!save().disabled);
    link('Undo').click();                                // the first one again
    link('Edit').click();
    const ta = q('.gmedit', modal)[0];
    ta.value = 'hand made';
    link('Done').click();
    save().click(); await settle();
    const post = calls.filter((c) => c.url.endsWith('/resolve')).pop();
    assert.deepStrictEqual(post.body, { repo: 'cheshmeh-web-app', where: 'local', path: 'web/x.ts', text: 'a\nhand made\nb\nm2\nt2\n' });
    assert.match(q('.gbanner', modal)[0].textContent, /commit to finish the merge/);
    assert.ok(!q('.gfile.conflict', modal).length);
    q('.icon-btn', modal)[0].click();
  },

  async 'git panel: a pull that stops with conflicts opens them here, one file after another'() {
    const file = (path, conflict) => ({ path, x: conflict ? 'U' : 'M', y: conflict ? 'U' : ' ', conflict, untracked: false });
    const status = (a, b) => Object.assign({}, apiStatus(), { merging: true, conflicts: a + b, files: [file('a.go', !!a), file('b.go', !!b)] });
    const realFetch = global.fetch;
    const answer = (res) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(res) });
    let after = status(1, 1);
    global.fetch = window.fetch = (url, opts) => {
      if (url === '/api/git/cheshmeh/pull') { realFetch(url, opts); return answer({ output: 'conflicts', status: after }); }
      if (url === '/api/git/cheshmeh/resolve') {
        realFetch(url, opts);
        after = JSON.parse(opts.body).path === 'a.go' ? status(0, 1) : status(0, 0);
        return answer({ status: after });
      }
      if (url.startsWith('/api/git/cheshmeh/status?repo=cheshmeh-api-service')) return answer(after);
      return realFetch(url, opts);
    };
    try {
      for (const all of [false, true]) {          // the Pull button of one repository, then "Pull N repos"
        after = status(1, 1);
        q('.act').find((b) => b.textContent.indexOf('Git') === 0).click(); await settle();
        const modal = q('.modal').pop();
        const asked = (path) => calls.filter((c) => c.url.indexOf('/conflict?repo=cheshmeh-api-service') > 0 && c.url.endsWith('path=' + path)).length;
        const a0 = asked('a.go'), b0 = asked('b.go');
        if (all) q('.gall-pull', modal)[0].click();
        else { after = apiStatus(); q('.grepo', modal)[0].click(); await settle(); after = status(1, 1); q('.gsync-btn', modal)[0].click(); }
        await settle(); await settle();
        assert.strictEqual(asked('a.go'), a0 + 1, 'the first conflict opens by itself');
        assert.match(q('.gdhead', modal)[0].textContent, /2 conflicts left/);
        assert.ok(!q('.toast').some((t) => /resolve them in VS Code/.test(t.textContent)));
        q('button', modal).find((b) => b.textContent === 'All current').click();
        q('.gmsave', modal)[0].click(); await settle();
        assert.strictEqual(asked('b.go'), b0 + 1, 'then the next conflicted file');
        q('button', modal).find((b) => b.textContent === 'All incoming').click();
        q('.gmsave', modal)[0].click(); await settle();
        assert.match(q('.gbanner', modal)[0].textContent, /commit to finish the merge/);
        q('.icon-btn', modal)[0].click();        // a real close: no stale entry for the later tests
      }
    } finally { global.fetch = window.fetch = realFetch; }
  },

  async 'git panel: the repository list says what each one needs; pull, push and fetch in one click'() {
    q('.act').find((b) => b.textContent.indexOf('Git') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    assert.ok(modal.classList.contains('gitdlg'));
    let rows = q('.grepo', modal);
    // the clean repository is behind: a purple dot, ↓2, its branch
    assert.ok(rows[0].classList.contains('s-pull'));
    assert.deepStrictEqual(q('.gb', rows[0]).map((b) => b.textContent), ['↓2']);
    assert.match(rows[0].querySelector('.grepo-br').textContent, /main/);
    assert.deepStrictEqual(q('.gb', rows[1]).map((b) => b.textContent), ['!1', '2', '↓2']);
    // the one with conflicts is left out of "Pull all"
    const pullAll = q('.gall-pull', modal)[0];
    assert.strictEqual(pullAll.textContent, '↓ Pull 1 repo');
    assert.ok(!q('.gall-push', modal).length, 'nothing to push');
    // open the clean one: the header says it plainly and offers the one button that fixes it
    rows[0].click(); await settle();
    const head = q('.ghead', modal)[0];
    assert.ok(head.classList.contains('s-pull'));
    assert.match(head.textContent, /↓2 to pull — 2 new commits on origin\/main/);
    assert.match(q('.gfetched', modal)[0].textContent, /^checked 3m ago$/);
    const sync = q('.gsync-btn', modal)[0];
    assert.strictEqual(sync.textContent, 'Pull ↓2');
    sync.click(); await settle();
    const pull = calls.filter((c) => c.url === '/api/git/cheshmeh/pull').pop();
    assert.strictEqual(pull.body.repo, 'cheshmeh-api-service');
    assert.match(q('.ghead', modal)[0].textContent, /✓ Up to date with origin\/main/);
    assert.ok(!q('.gsync-btn', modal).length, 'nothing left to do');
    assert.deepStrictEqual(q('.gpill', q('.grepo', modal)[0]).map((b) => b.textContent), ['✓']);
    // fetch all asks every repository
    const before = calls.length;
    q('.gfetch-all', modal)[0].click(); await settle();
    assert.deepStrictEqual(calls.slice(before).filter((c) => c.url === '/api/git/cheshmeh/fetch').map((c) => c.body.repo).sort(),
      ['cheshmeh-api-service', 'cheshmeh-web-app']);
    assert.ok(q('.toast').some((t) => /Fetched 2 repos/.test(t.textContent)));
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'git panel: commit sits under the branch; a git error stays in the dialog with the fix'() {
    q('.act').find((b) => b.textContent.indexOf('Git') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    const main = q('.gmain', modal)[0];
    const kids = Array.from(main.children).map((c) => c.className.split(' ')[0]);
    assert.deepStrictEqual(kids.slice(0, 3), ['ghead', 'gcbox', 'gerror'], 'commit box right under the branch card');
    assert.ok(!q('.modal-foot', modal).length, 'no footer any more');
    assert.ok(q('.gdiscard', q('.gall', modal)[0]).length, 'Discard… next to Select all');
    assert.match(q('textarea', q('.gcbox', modal)[0])[0].placeholder, /Ctrl\+Enter to commit on "main"/);
    global.gitFail = 'fetch';
    q('.gfetch', modal)[0].click(); await settle();
    const err = q('.gerror', modal)[0];
    assert.ok(!err.classList.contains('hidden'), 'error shown in the dialog');
    assert.match(err.textContent, /Fetch failed/);
    assert.match(err.textContent, /\[rejected\].*fetch first/);
    assert.match(err.textContent, /Pull first, then push/);
    assert.ok(q('button', err).some((b) => b.textContent === 'Pull & push'));
    global.gitFail = '';
    q('.gerror-x', err)[0].click();
    assert.ok(err.classList.contains('hidden'), 'dismissed');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'git panel: history shows what to push and pull; files in .gitignore can be untracked'() {
    gitStatus.files.push({ path: '.env', x: ' ', y: 'M', conflict: false, untracked: false, ignored: true });
    q('.act').find((b) => b.textContent.indexOf('Git') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    assert.match(q('.ghead', modal)[0].textContent, /↓2 to pull/);
    // .gitignore'd but tracked
    assert.ok(q('.ftag', modal).some((t) => t.textContent === 'ignored'));
    const stop = q('button', modal).find((b) => b.textContent === 'Stop tracking it');
    assert.ok(stop, 'offers to stop tracking it');
    stop.click(); await settle();
    const un = calls.filter((c) => c.url === '/api/git/cheshmeh/untrack').pop();
    assert.deepStrictEqual(un.body.files, ['.env']);
    assert.ok(!q('button', modal).some((b) => b.textContent === 'Stop tracking it'));
    // history
    q('.gtab', modal).find((b) => b.textContent === 'History').click(); await settle();
    assert.match(q('.hsum', modal)[0].textContent, /↑ 1 commit to push · ↓ 1 commit to pull/);
    const rows = q('.hrow', modal);
    assert.deepStrictEqual(rows.map((r) => [r.querySelector('.hm').textContent, r.querySelector('.hsub').textContent]),
      [['↓', 'from GitHub'], ['↑', 'my change'], ['✓', 'old']]);
    assert.ok(q('.href', rows[1]).some((r) => r.textContent === 'main'));
    rows[1].click(); await settle();
    assert.ok(calls.some((c) => c.url.indexOf('/api/git/cheshmeh/show?repo=cheshmeh-web-app&where=local&hash=' + 'a'.repeat(40)) === 0));
    assert.match(q('.gdiff', modal)[0].textContent, /\+added line/);
    gitStatus.files.pop();
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'a Claude tab inside the real app loads history and streams (no name clashes)'() {
    const before = global.sockets.length;
    byText('.act', 'Chat').click();
    q('button', q('.menu').pop()).find((b) => b.textContent.indexOf('Claude') === 0).click();
    await settle();
    const ws = global.sockets[global.sockets.length - 1];
    assert.ok(global.sockets.length > before, 'chat connected');
    ws.onopen();
    const feed = (m) => ws.onmessage({ data: JSON.stringify(m) });
    feed({ t: 's', state: { alive: true, busy: false }, events: [{ type: '_history', entries: [
      { type: 'user', message: { content: [{ type: 'text', text: 'سلام' }] } },
      { type: 'assistant', message: { id: 'h1', content: [{ type: 'text', text: 'سلام! چطور کمکت کنم؟' }] } }] }] });
    feed({ t: 'e', e: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm2' } } } });
    feed({ t: 'e', e: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } } });
    feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm2', content: [{ type: 'text', text: 'خوبم' }] } } });
    const pane = q('.pane.chat').pop();
    assert.strictEqual(q('.amsg', pane).length, 2);
    assert.match(pane.textContent, /چطور کمکت کنم/);
    assert.ok(!q('.toast').some((t) => /error/i.test(t.textContent)), 'no display errors');
  },

  async 'each project has its own colour on its tabs'() {
    const tabs = q('.tab');
    const proj = tabs.filter((t) => t.classList.contains('colored'));
    assert.ok(proj.length >= 1, 'project tabs are coloured');
    proj.forEach((t) => assert.match(t.style['--pc'], /^#[0-9a-f]{6}$/));
    // set a colour from the project menu → server called, tabs repainted
    state.projects[0].color = '#123456';
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim() === 'Colour…').click();
    await settle();
    q('.swatch')[2].click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/color/cheshmeh').pop();
    assert.match(post.body.color, /^#[0-9a-f]{6}$/);
    assert.ok(q('.tab').filter((t) => t.classList.contains('colored')).every((t) => t.style['--pc'] === '#123456'));
  },

  async 'git badges show changes, push and pull counts'() {
    await settle();
    const gitBtn = q('.act').find((b) => b.textContent.indexOf('Git') === 0);
    const badges = q('.gb', gitBtn).map((b) => b.textContent);
    assert.deepStrictEqual(badges, ['3', '↑1', '↓2']);
    // a collapsed project shows the badges on its row too; a clean one shows nothing there
    const heads = q('.proj-head');
    assert.strictEqual(q('.gb', heads[1]).length, 0);
    q('.pv-git')[0].click();
    assert.deepStrictEqual(q('.proj').map(row => row.dataset.proj), ['cheshmeh']);
    q('.pv-all')[0].click();
    assert.strictEqual(q('.proj').length, 2);
  },

  async 'docker: the project shows its containers; logs, restart and a crash notice'() {
    document.body.querySelector('#modal-root').replaceChildren();
    assert.ok(q('.gb', q('.proj-head')[0]).some((b) => b.textContent === '▣1'), 'a crashed container shows on the project');
    q('.act.more')[0].click();
    const dk = q('button').find((b) => b.textContent.indexOf('Docker containers…') === 0);
    assert.strictEqual(dk.querySelector('.k').textContent, '2/3 · 1 down', 'the menu shows running/total');
    assert.strictEqual(q('button').find((b) => b.textContent.indexOf('Port forwarding…') === 0).querySelector('.k').textContent, '1/1');
    dk.click();
    await settle();
    const modal = q('.modal').pop();
    const rows = q('.dkrow', modal);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('b').textContent), ['api', 'db', 'worker']);
    assert.match(rows[0].textContent, /up 2h/);
    assert.match(rows[2].textContent, /crashed · exit 1/);
    assert.ok(!q('button', rows[2]).some((b) => b.textContent === 'Shell'), 'no shell in a stopped container');
    q('button', rows[0]).find((b) => b.textContent === 'Logs').click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST').pop();
    assert.deepStrictEqual([post.body.kind, post.body.project, post.body.container, post.body.action], ['docker', 'cheshmeh', 'cheshmeh-api-1', 'logs']);
    // a crash reported by the server's watcher appears as a toast after the next refresh
    dockerSummary.events = [{ seq: 1, project: 'cheshmeh', name: 'cheshmeh-worker-1', service: 'worker', why: 'stopped with exit code 1', t: now }];
    dockerSummary.seq = 1;
    q('button', rows[2]).find((b) => b.textContent === 'Start').click();
    await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/docker/cheshmeh' && c.method === 'POST').pop().body, { container: 'cheshmeh-worker-1', action: 'start' });
    assert.ok(q('.toast').some((t) => /cheshmeh · worker: stopped with exit code 1/.test(t.textContent)), 'crash toast');
  },

  async 'ports: a docker port becomes a tunnel; tunnels toggle from the sidebar'() {
    const modal = q('.modal').pop();
    const chips = q('.pchip', modal);
    assert.deepStrictEqual(chips.map((c) => c.classList.contains('on')), [false, true], 'db is already forwarded');
    chips[0].click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/tunnels/cheshmeh').pop();
    assert.deepStrictEqual(post.body.tunnels.map((t) => [t.name, t.localPort, t.remotePort, t.on]), [['db', 5432, 5432, true], ['api', 18080, 18080, true]]);
    document.body.querySelector('#modal-root').replaceChildren();
    await settle();
    const lines = q('.tline');
    assert.strictEqual(q('.tline', q('.project-services').find(el => el.querySelector('.tline'))).length, 2);
    assert.deepStrictEqual(lines.map((l) => l.querySelector('.nm').textContent), ['db', 'api']);
    lines[0].dispatch('click');
    await settle();
    const tog = calls.filter((c) => c.url === '/api/tunnels/cheshmeh/t1').pop();
    assert.deepStrictEqual(tog.body, { on: false });
  },

  async 'ports dialog edits tunnels'() {
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.indexOf('Port forwarding…') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    assert.strictEqual(q('.cmd-edit', modal).length, 2);
    // what can be forwarded: the containers' published ports, already-forwarded ones marked
    await settle(); await settle();
    const avail = q('.pchip', q('.tavail', modal)[0]);
    assert.deepStrictEqual(avail.map((b) => b.textContent), ['api :18080→8080 ✓', 'db :5432 ✓']);
    assert.ok(avail.every((b) => b.disabled));
    q('.btn', modal).find((b) => b.textContent === '+ Add').click();
    const boxes = q('.cmd-edit', modal);
    const ins = q('input', boxes[2]);
    ins[0].value = 'web'; ins[3].value = '4200';
    q('.btn.primary', modal).pop().click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/tunnels/cheshmeh').pop();
    assert.deepStrictEqual(post.body.tunnels[2], { name: 'web', localPort: '', remoteHost: '127.0.0.1', remotePort: '4200', on: true, http: false });
    assert.strictEqual(q('.modal').length, 0);
  },

  async 'Claude usage: limits in the sidebar, details on click'() {
    const local = document.body.querySelector('#codex-local');
    assert.match(local.textContent, /Local7d0%/);
    assert.match(document.body.querySelector('#codex-server').textContent, /Server7d13%/);
    local.onclick(); // The DOM stub only dispatches addEventListener handlers.
    await settle();
    assert.match(q('.modal').pop().textContent, /Weekly0% used/);
    assert.match(q('.modal').pop().textContent, /Connected9Router · test-model · 42 ms/);
    q('.icon-btn', q('.modal').pop())[0].click();
    const el = document.body.querySelector('#usage');
    assert.ok(!el.classList.contains('hidden'));
    assert.deepStrictEqual(q('.um', el).map((m) => m.textContent), ['5h38%', '7d12%']);
    assert.match(el.title, /5-hour limit: 38% used, resets in (59m|1h 0m)/);
    document.body.querySelector('#btn-usage').click();
    const modal = q('.modal').pop();
    await settle();
    assert.match(modal.textContent, /Weekly13% usedReset/);
    assert.doesNotMatch(modal.textContent, /Claude subscription|API prices|Claude · Server/);
    modal.querySelector('.usage-claude').click();
    await settle();
    assert.doesNotMatch(modal.textContent, /Codex ·|Weekly13%/);
    assert.match(modal.textContent, /Claude · Server/);
    assert.match(modal.textContent, /today \$1\.50 · last 7 days \$7\.25/);
    assert.match(modal.textContent, /cheshmeh \$1\.20 · shop \$0\.30/);
    modal.querySelector('.usage-codex').click();
    await settle();
    assert.doesNotMatch(modal.textContent, /API prices|Claude · Server/);
    q('.icon-btn', modal)[0].click();
    // close to the limit → one warning
    usage.limits.windows.five_hour.used = 0.85;
    global.dispatchEvent && global.dispatchEvent(new CustomEvent('sw-usage'));
    await new Promise((r) => setTimeout(r, 700));
    await settle();
    assert.ok(q('.toast').some((t) => /85% of the 5-hour limit/.test(t.textContent)));
  },

  async 'Claude usage: admins see every user, the heavy one marked'() {
    document.body.querySelector('#usage').click();
    for (let i = 0; i < 6; i++) await settle();
    assert.ok(!/Use per user/.test(q('.modal').pop().textContent), 'not an admin: nothing');
    q('.icon-btn', q('.modal').pop())[0].click();
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
    adminUsage = { admin: true, installed: true, generated: Date.now() / 1000, users: [
      { user: 'sara', high: false, online: [], running: [], series: { '~/api': { [day(0)]: [1, 100, 10, 2], [day(20)]: [40, 9000, 900, 30] } } },
      { user: 'ali', high: true, online: [{ from: '10.0.0.5' }, { from: 'tmux(1842954).%1' }], running: [{ path: '~/shop', n: 1 }],
        series: { '~/shop': { [day(0)]: [8, 2000, 300, 10], [day(1)]: [27, 5000, 800, 20] }, '~/blog': { [day(2)]: [5, 1000, 100, 3] } } }] };
    document.body.querySelector('#usage').click();
    for (let i = 0; i < 6; i++) await settle();
    const btn = q('.btn', q('.modal').pop()).find((b) => b.textContent === 'Use per user…');
    btn.click();
    const modal = q('.modal').pop();
    // last 7 days: ali first ($40), sara $1; 2 sessions, the tmux line is not an address
    let rows = q('.arow', modal);
    assert.deepStrictEqual(rows.map((r) => q('b', r)[0].textContent), ['ali', 'sara']);
    assert.ok(rows[0].classList.contains('high'));
    assert.match(rows[0].textContent, /heavy use.*\$40\.00.*online · 2 sessions from 10\.0\.0\.5$/);
    assert.strictEqual(q('.acol', modal).length, 7);
    assert.match(q('.astats', modal)[0].textContent, /^\$41\.00cost/);
    // 30 days: sara's old day counts, she is first
    q('.chip', modal).find((c) => c.textContent === '30 days').click();
    rows = q('.arow', modal);
    assert.deepStrictEqual(rows.map((r) => q('b', r)[0].textContent), ['sara', 'ali']);
    assert.strictEqual(q('.acol', modal).length, 30);
    // a user → their projects → one project's days
    rows[1].click();
    assert.match(q('.acrumb', modal)[0].textContent, /All users › ali/);
    assert.match(modal.textContent, /working now: ~\/shop/);
    const projs = q('.arow', modal);
    assert.deepStrictEqual(projs.map((r) => q('b', r)[0].textContent), ['~/shop', '~/blog']);
    projs[0].click();
    assert.match(q('.acrumb', modal)[0].textContent, /ali › ~\/shop/);
    const trs = q('tr', modal);
    assert.strictEqual(trs.length, 3);
    assert.match(trs[1].textContent, /\$8\.00/);
    assert.match(q('.astats', modal)[0].textContent, /\$35\.00cost.*30replies.*2active days/);
    q('a', q('.acrumb', modal)[0])[0].click();
    assert.strictEqual(q('.arow', modal).length, 2);
    q('.icon-btn', modal)[0].click();
    assert.strictEqual(q('.modal').length, 0);
    // set up by an older version: the one line to run, with a full path
    adminUsage = { admin: true, installed: false, me: 'esi' };
    document.body.querySelector('#usage').click();
    for (let i = 0; i < 6; i++) await settle();
    q('.btn', q('.modal').pop()).find((b) => b.textContent === 'Use per user…').click();
    assert.match(q('.modal').pop().textContent, /curl -fsSLo \/tmp\/admin_usage\.py https:\/\/raw\.githubusercontent\.com\/.*&& sudo python3 \/tmp\/admin_usage\.py install --admins esi/);
    q('.icon-btn', q('.modal').pop())[0].click();
    adminUsage = { admin: false };
  },

  async 'Settings → Claude: shared Claude login card with a live dot; admins get the form, others see why not'() {
    const open = async () => {
      document.body.querySelector('#modal-root').replaceChildren();
      document.body.querySelector('#btn-settings').click();
      q('button').find((b) => b.textContent.trim() === 'Settings…').click();
      for (let i = 0; i < 6; i++) await settle();
      const m = q('.modal').pop();
      q('.set-tab', m).find((b) => b.textContent === 'Claude').click();
      return m;
    };
    document.body.querySelector('#btn-usage').click();
    for (let i = 0; i < 6; i++) await settle();
    let modal = q('.modal').pop();
    assert.doesNotMatch(modal.textContent, /Shared Claude login/);   // moved out of Claude usage
    q('.icon-btn', modal)[0].click();
    global.sharedLogin = { on: true, by: 'esi' };
    modal = await open();
    const card = q('.slogin', modal)[0];
    assert.ok(card, 'card in the Claude tab');
    assert.match(card.textContent, /Shared: on.*set by esi/);
    assert.ok(q('.sdot', card)[0].className.includes('on'));
    assert.ok(q('.btn', card).some((b) => b.textContent === 'Replace'));
    assert.ok(!q('.slogin-use', card).length, 'no switch without an own login');
    q('.icon-btn', modal)[0].click();
    // own login (expired) + shared: says which one chats use, and switches
    global.sharedLogin = { on: true, by: 'esi', own: 'expired', pref: 'auto', using: 'shared' };
    modal = await open();
    let sc = q('.slogin', modal)[0];
    assert.match(sc.textContent, /Your chats use: The shared Claude login.*Your own login has expired/);
    assert.strictEqual(q('.btn', q('.slogin-use', sc)[0]).find((b) => b.className.includes('active')).textContent, 'Auto');
    q('.btn', q('.slogin-use', sc)[0]).find((b) => b.textContent === 'Mine').click();
    for (let i = 0; i < 4; i++) await settle();
    assert.ok(calls.some((c) => c.url === '/api/shared-login' && c.body && c.body.use === 'own'));
    assert.match(sc.textContent, /Your chats use: Your own Claude login/);
    assert.strictEqual(q('.btn', q('.slogin-use', sc)[0]).find((b) => b.className.includes('active')).textContent, 'Mine');
    q('.icon-btn', modal)[0].click();
    global.sharedLogin = { admin: false };
    modal = await open();
    assert.match(q('.slogin', modal)[0].textContent, /Shared: off.*Only a server admin can set it/);
    assert.ok(!q('.sdot', modal)[0].className.includes('on'));
    q('.icon-btn', modal)[0].click();
    delete global.sharedLogin;
    // installed app: Save gives the one sudo line to run on the server
    modal = await open();
    let c = q('.slogin', modal)[0];
    q('input', c).find((i) => i.getAttribute('type') === 'password').value = 'sk-ant-oat01-xyz';
    global.sharedLogin = { server: true, by: '', command: 'sudo install -o root -g root -m 644 /h/t /etc/simab-claude-token && rm -f /h/t' };
    q('.btn', c).find((b) => b.textContent === 'Save').click();
    for (let i = 0; i < 4; i++) await settle();
    assert.match(c.textContent, /Run once on the server to finish:sudo install .*\/etc\/simab-claude-token/);
    assert.ok(q('.btn', c).some((b) => b.textContent === 'Copy'));
    q('.icon-btn', modal)[0].click();
    delete global.sharedLogin;
    global.sharedLoginErr = 'boom';                   // an error is shown, never swallowed
    modal = await open();
    c = q('.slogin', modal)[0];
    assert.match(c.textContent, /Shared Claude login.*Could not load: boom/);
    assert.ok(q('.sdot', c)[0].className.includes('err'));
    q('.icon-btn', modal)[0].click();
    delete global.sharedLoginErr;
    localStorage.setItem('sw-set-tab', '');
  },

  async 'history lists what you did and can continue a chat'() {
    extraSessions = [{ id: '11111111-2222-3333-4444-555555555555', mtime: 1, title: 'Payment page bug', first: '', last: '', prompts: 1 }];
    document.body.querySelector('#btn-history').click();
    await settle();
    extraSessions = [];
    const modal = document.body.querySelector('.modal');
    assert.strictEqual(q('.hrow', modal).length, 1, 'sessions only by default');
    const provider = modal.querySelector('.hist-provider');
    provider.value = ''; provider.dispatch('change');
    const rows = q('.hrow', modal);
    assert.strictEqual(rows.length, 3);
    // Claude's title for the conversation first, what was written after it
    assert.strictEqual(q('.httl', rows[0])[0].textContent, 'Payment page bug');
    assert.strictEqual(q('.hsaid', rows[0])[0].textContent, 'باگ پرداخت را درست کن');
    assert.ok(calls.some((c) => c.url === '/api/claude-sessions/cheshmeh'));
    assert.deepStrictEqual(q('.hday', modal).map((d) => d.textContent).slice(0, 1), ['Today']);
    assert.ok(rows[1].classList.contains('fail'), 'failed run is marked');
    assert.match(rows[2].textContent, /commit: payment bug/);
    const search = modal.querySelector('input');
    search.value = 'page bug'; search.dispatch('input');
    assert.strictEqual(q('.hrow', modal).length, 1, 'the title is searched too');
    search.value = 'پرداخت'; search.dispatch('input');
    assert.strictEqual(q('.hrow', modal).length, 1);
    const btns = q('.btn', q('.hrow', modal)[0]).filter((b) => !b.classList.contains('hdel')).map((b) => b.textContent);
    assert.deepStrictEqual(btns, ['Open'], 'opens in our own chat panel — no text terminal');
    q('.btn', q('.hrow', modal)[0])[0].click();
    await settle();
    const posts = () => calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST');
    const post = posts().pop();
    assert.deepStrictEqual([post.body.kind, post.body.resume], ['chat', '11111111-2222-3333-4444-555555555555']);
    assert.strictEqual(post.body.title, 'Claude · Payment page bug');
    // opening the same conversation again focuses its tab instead of a second copy
    const n = posts().length;
    document.body.querySelector('#btn-history').click();
    await settle();
    const m2 = q('.modal').pop();
    q('.btn', q('.hrow', m2)[0])[0].click();
    await settle();
    assert.strictEqual(posts().length, n);
  },

  async 'add project from the server is fully graphical'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.add-link').find((b) => b.textContent === '+ add project').click();
    await settle();
    const modal = q('.modal').pop();
    assert.deepStrictEqual(q('.segb', modal).map((b) => b.querySelector('b').textContent), ['From the server', 'From this machine', 'Server only', 'Local only']);
    const rows = q('.frow', modal);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('.fname').textContent), ['shop', 'cheshmeh']);
    assert.ok(rows[1].disabled, 'already synced folder cannot be picked');
    rows[0].click();
    await settle();
    const local = q('input', modal).find((i) => i.value === '~/shop');
    assert.ok(local, 'local folder filled in');
    q('.btn.primary', modal).pop().click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/add-project').pop();
    // my other computer already syncs this folder: its Not synced list, not the defaults
    assert.deepStrictEqual(post.body, { mode: 'download', remote: '/home/esi/shop', local: '~/shop', name: '', git: false, streams: 4, ignores: ['node_modules', '/vendor'] });
    assert.ok(q('.toast').some((t) => /shop: downloading in the background/.test(t.textContent)));
  },

  async 'add project from this machine: Browse… the server folders, go in and out, pick'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.add-link').find((b) => b.textContent === '+ add project').click();
    await settle();
    const modal = q('.modal').pop();
    q('.segb', modal).find((b) => b.querySelector('b').textContent === 'From this machine').click();
    const inputs = q('input', modal);
    const local = inputs.find((i) => i.getAttribute('placeholder') === '~/projects/my-project');
    const remote = inputs.find((i) => i.getAttribute('placeholder') === '~/my-project');
    local.value = '/Users/me/code/my-shop';
    const ign = q('textarea', modal)[0];
    assert.strictEqual(ign.value, 'node_modules\ndist', 'Not synced starts with the defaults');
    ign.value = 'node_modules\n/dist, *.log\n';
    const browse = q('button', modal).filter((b) => b.textContent === 'Browse…').pop();
    browse.click(); await settle();
    const dlg = q('.modal').pop();
    assert.notStrictEqual(dlg, modal, 'its own window');
    const names = () => q('.frow', dlg).map((r) => r.querySelector('.fname').textContent);
    assert.deepStrictEqual(names(), ['..', 'work', 'cheshmeh']);
    q('.frow', dlg)[1].click(); await settle();                       // into work
    assert.deepStrictEqual(names(), ['..', 'old-app']);
    q('.frow', dlg)[1].click(); await settle();                       // into old-app
    q('.frow', dlg)[0].click(); await settle();                       // .. back out
    assert.deepStrictEqual(names(), ['..', 'old-app']);
    const inside = q('button', dlg).find((b) => /^Inside it: /.test(b.textContent));
    assert.strictEqual(inside.textContent, 'Inside it: my-shop');
    inside.click(); await settle();
    assert.strictEqual(remote.value, '/home/esi/work/my-shop');
    assert.strictEqual(q('.modal').pop(), modal, 'back in Add project');
    // Use this folder
    browse.click(); await settle();
    const dlg2 = q('.modal').pop();
    assert.deepStrictEqual(q('.frow', dlg2).map((r) => r.querySelector('.fname').textContent), ['..', 'old-app'], 'opens where the typed folder is');
    q('button', dlg2).find((b) => b.textContent === 'Use this folder').click(); await settle();
    assert.strictEqual(remote.value, '/home/esi/work');
    q('.btn.primary', modal).pop().click(); await settle();
    const post = calls.filter((c) => c.url === '/api/add-project').pop();
    assert.deepStrictEqual([post.body.mode, post.body.remote, post.body.local], ['upload', '/home/esi/work', '/Users/me/code/my-shop']);
    assert.deepStrictEqual(post.body.ignores, ['node_modules', '/dist', '*.log']);
    assert.strictEqual(post.body.streams, 4, 'first copy: 4 connections at once by default');
    assert.strictEqual(localStorage.getItem('sw-copy-streams'), '4');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'upload progress shows under the project and a toast when it is done'() {
    state.projects[1].sync = { state: 'busy', label: 'syncing', progress: { files: 30, totalFiles: 120, bytes: 5242880, totalBytes: 20971520, percent: 25, eta: 3900 } };
    await new Promise((r) => setTimeout(r, 5200));       // the project list refreshes every 5 s
    await settle();
    const bar = q('.sbar')[0];
    assert.ok(bar, 'progress bar shown');
    assert.strictEqual(bar.querySelector('i').style.cssText, 'width:25%');
    assert.match(bar.textContent, /25% · 5\.0 MB \/ 20\.0 MB · 1 h 5 min left · 30\/120 items/);
    bar.click(); await settle();
    const act = q('.modal').pop();
    assert.match(act.textContent, /Sync activity — shop/);
    assert.ok(calls.some((c) => c.url === '/api/sync/shop/activity'), 'click on the bar: live activity');
    assert.deepStrictEqual(q('.sact-row', act).map((r) => r.className), ['sact-row down', 'sact-row err', 'sact-row down', 'sact-row up']);
    assert.match(q('.sact-now', act)[0].textContent, /Now to this computer · 1 \/ 3 files↓web\/big\.bin1\.0 KB \/ 4\.0 KB/);
    q('.icon-btn', act)[0].click(); await settle();
    state.projects[1].sync = { state: 'ok', label: 'in sync', progress: null };
    await new Promise((r) => setTimeout(r, 5200));
    await settle();
    assert.strictEqual(q('.sbar').length, 0);
    assert.ok(q('.toast').some((t) => /shop: sync finished/.test(t.textContent)));
  },

  async 'settings → Sync: from your other computers — sync all here, copy starter / run commands from another'() {
    document.body.querySelector('#modal-root').replaceChildren();
    document.body.querySelector('#btn-settings').click();
    q('button').find((b) => b.textContent.trim() === 'Settings…').click();
    await settle();
    const modal = q('.modal').pop();
    assert.ok(q('span', modal).some((x) => x.textContent === '1 project not on this computer yet'));
    q('button', modal).find((b) => b.textContent === 'Sync all to this computer…').click();
    await settle();
    let md = q('.modal').pop();
    assert.ok(q('input', md).some((i) => i.value === '~/shop'), 'the sync dialog, with shop');
    q('button', md).find((b) => b.textContent === 'Cancel').click();
    q('button', modal).find((b) => b.textContent === 'Copy from another computer…').click();
    await settle();
    md = q('.modal').pop();
    assert.strictEqual(q('option', md).map((o) => o.textContent).join(), 'desk');
    assert.ok(md.textContent.indexOf('starter · 2 commands · colour') >= 0, 'only projects that are here, with what it has: ' + md.textContent);
    assert.ok(md.textContent.indexOf('blog') < 0);
    q('input', md).filter((i) => i.getAttribute('type') === 'checkbox')[2].checked = false;          // not the names
    q('button', md).find((b) => b.textContent === 'Copy').click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/copy-from' && c.method === 'POST').pop();
    assert.deepStrictEqual(post.body, { dev: 'd1', kinds: ['starter', 'commands', 'color'], remotes: ['/home/esi/cheshmeh'] });
    assert.ok(q('.toast').some((t) => /Copied: 1 starter messages, 2 run commands/.test(t.textContent)));
    q('button', modal).find((b) => b.getAttribute('title') === 'Close (Esc)').click();      // closed, not just removed (the stack)
  },

  async 'settings → Sync: projects with server copies; this computer\'s copy becomes the reference, asked when the shared folder has its own work'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const pr = global.SW.project('cheshmeh');
    pr.copyOf = '~/cheshmeh';
    try {
      document.body.querySelector('#btn-settings').click();
      q('button').find((b) => b.textContent.trim() === 'Settings…').click();
      await settle();
      const modal = q('.modal').pop(), box = () => q('.copies-box', modal)[0];
      assert.match(box().textContent, /1 project with server copies/);
      assert.match(box().textContent, /@laptop \(this computer\) · @desk \(desk\)/);
      assert.ok(q('button', box()).find((b) => b.textContent === 'Remove @desk').disabled, 'desk has work not pushed');
      mergeAnswer = { ok: false, ask: ['api: files not committed in the shared folder'], removed: false, why: '' };
      q('button', box()).find((b) => b.textContent === 'Use the shared folder for all 1…').click();
      await settle();
      q('button', q('.modal').pop()).find((b) => b.textContent === 'Move').click();
      await settle();
      const ask = q('.modal').pop();
      assert.match(ask.textContent, /api: files not committed in the shared folder\. Move anyway\? Your copy wins/);
      mergeAnswer = { ok: true, removed: true, why: '', remote: '~/cheshmeh', newer: [] };
      q('button', ask).find((b) => b.textContent === 'Move anyway').click();
      await settle();
      assert.deepStrictEqual(calls.filter((x) => x.url === '/api/sync/cheshmeh/merge-copy').slice(-2).map((x) => x.body), [{}, { force: true }]);
      assert.ok(q('.toast').some((t) => /Now in the shared folder: cheshmeh/.test(t.textContent)));
      q('button', modal).find((b) => b.getAttribute('title') === 'Close (Esc)').click();
    } finally { delete pr.copyOf; mergeAnswer = null; }
  },

  async 'settings shows prerequisites and installs a missing one'() {
    document.body.querySelector('#modal-root').replaceChildren();
    document.body.querySelector('#btn-settings').click();
    q('button').find((b) => b.textContent.trim() === 'Settings…').click();
    await settle();
    const modal = q('.modal').pop();
    const rows = q('.preq', modal);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('b').textContent), ['mutagen', 'jq', 'docker']);
    rows[1].querySelector('.btn').click();
    await settle();
    assert.ok(calls.some((c) => c.url === '/api/prereqs/jq' && c.method === 'POST'));
    assert.ok(q('input', modal).some((i) => i.value === 'esi'), 'connection loaded');
    assert.ok(q('button', modal).some((b) => b.textContent === 'Uninstall…'));
    // one tab per section; only the chosen one shows, and it is remembered
    const tabs = q('.set-tab', modal).map((b) => b.textContent);
    assert.deepStrictEqual(tabs.slice(0, 4), ['Server', 'Sync', 'This machine', 'Share on your domain']);
    const groups = q('.set-group', modal);
    assert.deepStrictEqual(q('.set-category', modal).map(el => el.textContent), ['Connection', 'Assistants', 'Workspace', 'Application']);
    const sync = groups[tabs.indexOf('Sync')];
    const cards = q('.setting-card', sync);
    assert.deepStrictEqual(cards.map(el => el.querySelector('h3').textContent),
      ['Sync service', 'Automatic startup', 'Deletion protection', 'Ignored files', 'Other computers', 'Server copies', 'Service controls']);
    assert.ok(!cards[0].textContent.includes('Stop service'));
    assert.match(cards[6].textContent, /Stop service/);
    const search = modal.querySelector('.set-search');
    const visible = () => groups.filter(el => !el.classList.contains('hidden'));
    search.value = 'sync deletion'; search.dispatch('input');
    assert.strictEqual(visible().length, 1);
    assert.strictEqual(visible()[0], sync);
    assert.strictEqual(cards.filter(el => !el.classList.contains('hidden')).length, 1);
    search.value = 'docker'; search.dispatch('input');
    assert.ok(visible().includes(groups[tabs.indexOf('Notifications')]));
    search.value = 'codex usage'; search.dispatch('input');
    assert.ok(visible().includes(groups[tabs.indexOf('AI')]));
    search.value = 'zzznoresult'; search.dispatch('input');
    assert.strictEqual(visible().length, 0);
    window.dispatchEvent({ type: 'keydown', key: 'Escape', target: search, preventDefault() {} });
    assert.ok(modal.parentNode);
    search.dispatch('keydown', { key: 'Escape' });
    assert.strictEqual(search.value, '');
    assert.strictEqual(groups.filter((g) => !g.classList.contains('hidden')).length, 1);
    q('.set-tab', modal).find((b) => b.textContent === 'Share on your domain').click();
    assert.ok(!groups[3].classList.contains('hidden') && groups[0].classList.contains('hidden'));
    assert.strictEqual(localStorage.getItem('sw-set-tab'), 'Share on your domain');
    localStorage.setItem('sw-set-tab', '');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'sidebar: links of a project on the internet, who asks, who is online'() {
    const S = global.SW.S;
    S.share = { base: 'https://apps.x/esi', shares: [{ slug: 'cheshmeh', name: 'panel', project: 'cheshmeh', port: 6001, access: 'ask', tls: false,
      urls: ['https://apps.x/esi/cheshmeh/panel'] }],
      live: { asks: [{ id: 'aaaaaaaaaaaa', t: 'cheshmeh/panel', label: 'Chrome on Android', ip: '1.2.3.4', at: Date.now() / 1000 }],
        active: [{ t: 'cheshmeh/panel', label: 'Chrome on Windows', ip: '5.6.7.8', who: 'you', since: Date.now() / 1000, last: Date.now() / 1000 }],
        guests: [{ id: '0123456789abcdef', t: 'cheshmeh/panel', label: 'Safari on iPhone', ip: '9.9.9.9', exp: 0 }] } };
    S.shareSt = { 'cheshmeh/panel': 'on' };
    global.SW.renderProjects();
    const line = q('.share-line')[0];
    assert.ok(line, 'shown under the project');
    assert.ok(line.textContent.includes('panel → :6001') && line.textContent.includes('1 ?') && line.textContent.includes('1 online'), line.textContent);
    line.click();
    await settle();
    const modal = q('.modal').pop();
    assert.strictEqual(q('.share-n', modal).map((n) => n.textContent).join(), '1,1,1', 'asking, online, let in');
    assert.strictEqual(q('.seg-b.on', modal)[0].textContent, 'Ask me');
    q('button', modal).find((b) => b.textContent === '1 hour').click();
    q('button', modal).find((b) => b.textContent === 'Revoke').click();
    q('.seg-b', modal).find((b) => b.textContent === 'Anyone').click();
    await settle();
    assert.ok(calls.some((c) => c.url === '/api/share/port' && c.body.access === 'public'));
    assert.ok(calls.some((c) => c.url === '/api/pc/guest' && c.body.answer === 'hour' && c.body.id === 'aaaaaaaaaaaa'), 'the app answers on this computer');
    assert.ok(calls.some((c) => c.url === '/api/share/revoke' && c.body.id === '0123456789abcdef'));
    q('button', modal).find((b) => b.textContent === 'Close').click();
    S.share = null;
    // a question window is closed only by its answer, not by a touch beside it
    const md = global.SW.openModal({ title: 'Q', sticky: true, body: [] });
    const ov = q('.overlay').pop();
    ov.dispatch('mousedown', { target: ov });
    assert.ok(q('.overlay').includes(ov), 'still open');
    md.close();
  },

  async 'share: a port is shared from the project ⋯ menu, project preset'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const S = global.SW.S;
    S.share = { base: 'https://apps.x/esi', shares: [{ slug: 'cheshmeh', name: 'panel', project: 'cheshmeh', port: 6001, access: 'ask', tls: false, urls: [] }] };
    q('.proj-head')[0].querySelector('.icon-btn').click();
    const item = q('button').find((b) => b.textContent.indexOf('Share a port on your domain…') === 0);
    assert.strictEqual(item.querySelector('.k').textContent, '1', 'the menu shows how many are shared');
    item.click();
    await settle();
    const modal = q('.modal').pop();
    const sels = q('select', modal);
    assert.strictEqual(sels.length, 1, 'no project choice (the one of the menu), only the computer');
    assert.deepStrictEqual(q('option', sels[0]).map((o) => o.textContent), ['The project’s computer', 'laptop'], 'my computers to choose from');
    sels[0].value = 'a1b2c3d4e5f6';
    const ins = q('input', modal);
    ins[0].value = 'api'; ins[0].dispatch('input'); ins[1].value = '6000';
    assert.ok(modal.textContent.includes('https://apps.x/esi/cheshmeh/api'), 'the link is shown before sharing');
    q('.seg-b', modal).find((b) => b.textContent === 'Anyone').click();
    q('button', modal).find((b) => b.textContent === 'Share').click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/share/port').pop().body;
    assert.deepStrictEqual([post.project, post.name, post.port, post.access, post.on, post.pc], ['cheshmeh', 'api', '6000', 'public', true, 'a1b2c3d4e5f6']);
    S.share = null;
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'computers: only connected ones that have the project are offered (share port, builds)'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const S = global.SW.S;
    const pr = global.SW.project('cheshmeh');
    const devs = { devices: [{ id: 'a1b2c3d4e5f6', name: 'laptop', online: true }, { id: 'b2', name: 'desk', online: true }, { id: 'c3', name: 'old', online: false }],
      builds: { cheshmeh: 'computers' }, pins: {}, self: 'ffffffffffff' };
    const saved = fakePc.devs;
    fakePc.devs = devs;
    pr.pcs = ['b2', 'c3'];
    let st = global.SWComputers.buildState('cheshmeh', devs, '');
    assert.strictEqual(st.dev, 'desk', 'laptop is on but has not got the project; old has it but is off');
    pr.pcs = ['a1b2c3d4e5f6', 'b2'];
    // weak internet: one chat goes on on the server; every device reads the choice from the server
    st = global.SWComputers.buildState('cheshmeh', devs, 'server');
    assert.deepStrictEqual([st.on, st.ok, st.chat], ['server', true, true]);
    assert.strictEqual(global.SWComputers.buildState('cheshmeh', Object.assign({}, devs, { builds: { cheshmeh: 'local' } }), 'server').on, 'local', 'Local only: no files there');
    global.SWComputers._setInfo(Object.assign({}, devs, { chats: { k1: 'server', k2: '' } }));
    const sent = [];
    const ct = { info: { spec: { project: 'cheshmeh', relay: 'k1' } }, send: (m) => sent.push(m) };
    assert.strictEqual(global.SWComputers.pcOf(ct), 'server', 'chosen on another device');
    assert.strictEqual(global.SWComputers.bashWhere(ct, 'npm test'), '');
    const el0 = document.createElement('span');
    global.SWComputers.whereMenu(ct, 'cheshmeh', el0, st);
    q('button').find((b) => b.textContent.indexOf('Project setting (') >= 0).click();
    assert.deepStrictEqual(sent, [{ t: 'pc', pc: '' }], 'back to the computer');
    assert.strictEqual(global.SWComputers.pcOf(ct), '', 'at once, before the server has it');
    global.SWComputers.whereMenu(ct, 'cheshmeh', el0, { on: 'computers' });
    q('button').find((b) => b.textContent.indexOf('Server (weak internet)') >= 0).click();
    assert.deepStrictEqual(sent[1], { t: 'pc', pc: 'server' });
    assert.strictEqual(global.SWComputers.pcOf({ info: { spec: { relay: 'k2', pc: 'server' } } }), '', 'the server knows better than this tab');
    st = global.SWComputers.buildState('cheshmeh', devs, '');
    assert.strictEqual(st.dev, 'laptop', 'two connected, none chosen: ONE of them, never "laptop, desk"');
    devs.self = 'b2';
    st = global.SWComputers.buildState('cheshmeh', devs, '');
    assert.strictEqual(st.dev, 'desk', 'the computer the app runs on comes first');
    assert.match(st.text, /desk \(this computer; files synced/);
    assert.strictEqual(global.SWComputers.buildState('cheshmeh', devs, '', 'a1b2c3d4e5f6').dev, 'laptop', 'a chat opened on laptop stays there');
    devs.devices[1].online = false;
    st = global.SWComputers.buildState('cheshmeh', devs, '');
    assert.deepStrictEqual([st.dev, st.ok], ['desk', false], 'this one off: never the other computer (user 2026-11-27)');
    assert.match(st.text, /desk \(this computer\) is not connected/);
    devs.devices[1].online = true;
    devs.self = 'ffffffffffff';
    pr.pcs = [];
    st = global.SWComputers.buildState('cheshmeh', devs, '');
    assert.strictEqual(st.ok, false);
    assert.match(st.text, /None of your connected computers has this project/);
    pr.pcs = ['b2'];
    S.share = { base: '', shares: [] };
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.indexOf('Share a port on your domain…') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    assert.deepStrictEqual(q('option', q('select', modal)[0]).map((o) => o.textContent), ['The project’s computer', 'desk']);
    q('button', modal).find((b) => b.textContent === 'Cancel').click();
    await settle();
    delete pr.pcs;
    fakePc.devs = saved;
    S.share = null;
    document.body.querySelector('#modal-root').replaceChildren();
    document.body.querySelector('#menu-root').replaceChildren();
  },

  async 'settings: the browser the window opens in — an installed one, the default or a command'() {
    const keep = global.SW.S.settings;
    const open = async (browser) => {
      document.body.querySelector('#modal-root').replaceChildren();
      global.SW.S.settings = Object.assign({}, keep, { browser });
      document.body.querySelector('#btn-settings').click();
      q('button').find((b) => b.textContent.trim() === 'Settings…').click();
      await settle();
      const modal = q('.modal').pop();
      const sel = q('.br-sel', modal)[0];
      return { modal, sel, cmd: sel.parentNode.querySelectorAll('input')[0] };
    };
    const pick = (d, v) => { d.sel.value = v; d.sel.dispatch('change'); };
    const saved = async (d) => {
      q('.btn.primary', d.modal).pop().click();
      await settle();
      q('button', d.modal).find((b) => b.getAttribute('title') === 'Close (Esc)').click();      // the fake server sends no settings back: still open
      return calls.filter((c) => c.url === '/api/settings').pop().body.browser;
    };
    let d = await open('');
    assert.deepStrictEqual(d.sel.querySelectorAll('option').map((o) => o.value), ['', 'default', 'chrome', 'firefox', 'custom']);
    assert.strictEqual(d.sel.value, '');
    assert.ok(d.cmd.classList.contains('hidden'));
    pick(d, 'firefox');
    assert.strictEqual(await saved(d), 'firefox');
    d = await open('firefox');
    assert.strictEqual(d.sel.value, 'firefox', 'the saved one is chosen once the list is here');
    assert.ok(d.cmd.classList.contains('hidden'));
    pick(d, 'custom');
    assert.ok(!d.cmd.classList.contains('hidden'));
    d.cmd.value = 'opera {url}';
    assert.strictEqual(await saved(d), 'opera {url}');
    d = await open('opera {url}');
    assert.deepStrictEqual([d.sel.value, d.cmd.value], ['custom', 'opera {url}']);
    pick(d, 'default');
    assert.strictEqual(await saved(d), 'default');
    global.SW.S.settings = keep;
    localStorage.setItem('sw-sounds-2', '');       // Save wrote them too
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'settings: a sound or a voice per chat state, kept on this device'() {
    document.body.querySelector('#modal-root').replaceChildren();
    document.body.querySelector('#btn-settings').click();
    q('button').find((b) => b.textContent.trim() === 'Settings…').click();
    await settle();
    const modal = q('.modal').pop();
    const rows = q('.snd-row', modal);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('.snd-name').textContent),
      ['Task done', 'Claude has a question', 'Claude needs permission', 'Plan ready', 'Stopped with an error', 'Voice language', 'Persian ▶ read']);
    assert.deepStrictEqual(q('.snd-fa', modal)[0].querySelectorAll('option').map((o) => o.value), ['piper', 'edge', 'off']);
    assert.strictEqual(q('.snd-fa', modal)[0].value, 'piper');
    const modes = q('.snd-mode', modal);
    assert.deepStrictEqual(modes[0].querySelectorAll('option').map((o) => o.textContent), ['Off', 'Sound', 'Voice']);
    assert.strictEqual(modes[0].value, 'voice');
    const tried = [];
    const play = global.SWSound.play;
    global.SWSound.play = (...a) => tried.push(a);
    modes[1].value = 'voice';
    q('.snd-try', modal)[1].click();
    modes[1].value = 'voice';
    assert.deepStrictEqual(tried[0], ['question', 'simab', { mode: 'voice', lang: 'en' }], '▶ tries the choice before saving');
    global.SWSound.play = play;
    assert.ok(!localStorage.getItem('sw-sounds-2'), 'not saved yet');
    q('.snd-lang', modal)[0].value = 'fa';
    modes[0].value = 'off';
    q('.snd-fa', modal)[0].value = 'edge';
    const keep = global.SW.S.settings;
    q('.btn.primary', modal).pop().click();
    await settle();
    global.SW.S.settings = keep;
    assert.deepStrictEqual(JSON.parse(localStorage.getItem('sw-sounds-2')),
      { done: 'off', question: 'voice', permission: 'voice', plan: 'voice', error: 'voice', lang: 'fa', faVoice: 'edge' });
    assert.ok(!('done' in calls.filter((c) => c.url === '/api/settings').pop().body), 'not sent to the server');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'move folders of a synced project'() {
    q('.proj-head')[0].querySelector('.icon-btn').click();
    const menuTexts = q('button', document.body.querySelector('#menu-root')).map((b) => b.textContent.trim());
    assert.ok(!menuTexts.some((t) => /^(Pause sync|Resume sync|Sync now|Not synced…|Move folders…|Stop syncing…)/.test(t)), 'sync options only in the Sync window');
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    const all = q('button', q('.modal').pop()).map((b) => b.textContent.trim());
    ['Sync now', 'Live activity', 'Move folders…', 'Stop syncing…'].forEach((t) => assert.ok(all.indexOf(t) >= 0, t));
    assert.ok(all.some((t) => /^(Pause|Resume) sync$/.test(t)) && all.some((t) => /\.git folders/.test(t)));
    const md0 = q('.modal').pop();
    assert.deepStrictEqual(q('.sy-tab', md0).map((b) => b.firstChild.textContent), ['Overview', 'Computers', 'Conflicts', 'What syncs', 'Where']);
    // Computers: my copy and the desk's, what is not the same said in words, a count on the tab
    const comp = q('.sy-pane', md0)[1];
    assert.strictEqual(q('.sy-comp', comp).length, 2);
    assert.match(comp.textContent, /This computer \(laptop\)/);
    assert.match(comp.textContent, /⚒ desk — 1 file not committed/);
    assert.match(comp.textContent, /⚒ desk — 1 commit not pushed/);
    assert.match(comp.textContent, /2 conflicts/);                 // the desk's own sync state
    assert.doesNotMatch(comp.textContent, /sync the same server folder right now/);   // each on its own copy
    assert.ok(q('.gb', comp).some((x) => x.textContent === '≠ here'));
    assert.strictEqual(q('.sy-n', q('.sy-tab', md0)[1])[0].textContent, '2');
    assert.match(q('.sy-pane', md0)[0].textContent, /2 things not the same on your other computers/);
    const rm = q('button', comp).find((x) => x.textContent === 'Remove this old copy…');
    assert.ok(rm && rm.disabled, 'desk not seen for 30 days, but work not pushed: cannot remove');
    const bringBtn = q('button', comp).find((x) => x.textContent === '↓ Bring desk’s work here');
    assert.ok(bringBtn && bringBtn.disabled, 'desk has files not committed: cannot bring yet');
    const sendBtn = q('button', comp).find((x) => x.textContent === '↑ Send my work to desk');
    assert.ok(sendBtn && !sendBtn.disabled);
    assert.strictEqual(q('.sy-why', comp)[0].textContent, 'Commit the changed files in desk first.');
    assert.ok(!q('button', comp).some((x) => /^Move everything/.test(x.textContent)), 'only on the shared folder');
    sendBtn.click();
    await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/sync/cheshmeh/bring').pop().body, { from: 'laptop', to: 'desk' });
    assert.strictEqual(q('.ign-edit', md0).length, 1);
    q('button').find((b) => b.textContent.trim() === 'Move folders…').click();
    await settle();
    const modal = q('.modal').pop();
    const inputs = q('input', modal);
    inputs[0].value = '/l/new-cheshmeh';
    q('.btn.primary', modal).pop().click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/move/cheshmeh').pop();
    assert.deepStrictEqual(post.body, { local: '/l/new-cheshmeh', remote: '' });
  },

  async 'Computers tab: why Send is off is written, and one button moves everything to the shared folder'() {
    const pr = global.SW.project('cheshmeh');
    const closeTop = () => dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    const open = async (mine, shared) => {
      if (compAnswer) closeTop();
      document.body.querySelector('#modal-root').replaceChildren();
      const repo = (o) => [Object.assign({ repo: '.', branch: 'main', head: 'aaaaaaa1', subject: 's', when: 1, dirty: 0, ahead: 0, behind: 0 }, o)];
      compAnswer = { base: '~/cheshmeh', here: '~/cheshmeh@laptop', folders: [
        { folder: '~/cheshmeh@laptop', copy: 'laptop', mine: true, who: [{ name: 'laptop', here: true, online: true }], repos: repo(mine) },
        { folder: '~/cheshmeh', copy: '', mine: false, who: [], repos: repo(shared) }] };
      q('.proj-head')[0].querySelector('.icon-btn').click();
      q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
      await settle();
      const comp = q('.sy-pane', q('.modal').pop())[1];
      return { btn: (t) => q('button', comp).find((x) => x.textContent === t), why: q('.sy-why', comp).map((x) => x.textContent).join() };
    };
    pr.copyOf = '~/cheshmeh';
    try {
      const move = 'Move everything to the shared folder…';
      let c = await open({ dirty: 3 }, { head: 'bbbbbbb2', behind: 5 });
      assert.ok(c.btn('↑ Send my work to Shared folder').disabled);
      assert.strictEqual(c.why, 'Commit the changed files here first.');
      assert.ok(!c.btn(move).disabled, 'nothing to commit by hand');
      const sent = calls.filter((x) => x.url === '/api/sync/cheshmeh/merge-copy').length;
      c.btn(move).click();
      await settle();
      const dlg = q('.modal').pop();
      assert.match(dlg.textContent, /no commit or push is made/);
      assert.strictEqual(calls.filter((x) => x.url === '/api/sync/cheshmeh/merge-copy').length, sent, 'asks first');
      mergeAnswer = { ok: true, removed: false, why: '1 sync conflict(s)', remote: '~/cheshmeh', newer: [], to: '' };
      q('button', dlg).find((x) => x.textContent === 'Move').click();
      await settle();
      assert.deepStrictEqual(calls.filter((x) => x.url === '/api/sync/cheshmeh/merge-copy').pop().body, {});
      assert.ok(q('.toast').some((x) => /old copy was kept: 1 sync conflict/.test(x.textContent)));
      c = await open({}, {});
      assert.ok(c.btn(move) && !c.btn('↑ Send my work to Shared folder') && !c.why);
      assert.strictEqual(q('.sy-kept').length, 0, 'nothing kept: nothing shown');
      keptItems = [
        { kind: 'copy', name: 'cheshmeh@laptop-20261130-101500', path: '/h/removed-copies/cheshmeh@laptop-20261130-101500', size: 2 * 1024 * 1024 * 1024, needed: false },
        { kind: 'backup', name: 'cheshmeh@laptop-20261130-101000', path: '/h/merge-backups/cheshmeh@laptop-20261130-101000', size: null, needed: true }];
      await open({}, {});
      let box = q('.sy-kept', q('.modal').pop())[0];
      assert.match(box.textContent, /2\.0 GB on the server/);
      assert.match(box.textContent, /Removed copy2\.0 GB2026-11-30 10:15 · \/h\/removed-copies/);
      assert.match(box.textContent, /Backupsize unknown/);
      const syncWin = q('.modal').pop(), del = q('button', box);
      assert.deepStrictEqual(del.map((x) => !!x.disabled), [false, true]);
      del[0].click();
      await settle();
      assert.match(q('.modal').pop().textContent, /cannot be undone/);
      assert.ok(!calls.some((x) => x.url === '/api/sync/cheshmeh/kept-delete'), 'asks first');
      q('button', q('.modal').pop()).find((x) => x.textContent === 'Delete').click();
      await settle();
      assert.deepStrictEqual(calls.filter((x) => x.url === '/api/sync/cheshmeh/kept-delete').pop().body, { kind: 'copy', name: 'cheshmeh@laptop-20261130-101500' });
      assert.strictEqual(q('button', q('.sy-kept', syncWin)[0]).length, 1);
    } finally {
      closeTop();
      compAnswer = null;
      keptItems = [];
      delete pr.copyOf;
      document.body.querySelector('#modal-root').replaceChildren();
    }
  },

  async 'Sync window is live: the copies, conflicts, old copies and the step of the move change by themselves'() {
    const pr = global.SW.project('cheshmeh');
    // the window's own 2 s timer, run by hand with the clock moved on
    const realInterval = global.setInterval, realNow = Date.now;
    // the clock starts just after a minute begins: the window redraws when the minute changes ("5m ago"),
    // so a real minute boundary inside the 7 s of ticks used to fail the "same nodes stay" check now and then
    const t0 = realNow(), base = Math.ceil(t0 / 60000) * 60000 + 500;
    let skip = 0, tick = null;
    Date.now = () => base + realNow() - t0 + skip;
    const ticks = async () => { for (let i = 0; i < 2; i++) { skip += 3500; tick(); await settle(); } };
    const repos = (head) => [{ repo: '.', branch: 'main', head: head, subject: 's', when: 1, dirty: 0, ahead: 0, behind: 0 }];
    const mine = (folder, copy, n) => ({ folder, copy, mine: true, repos: repos('aaaaaaa1'), who: [{ name: 'laptop', here: true, online: true, sync: { state: 'ok', label: 'in sync', conflicts: n } }] });
    const nCalls = (u) => calls.filter((c) => c.url === '/api/sync/cheshmeh/' + u).length;
    document.body.querySelector('#modal-root').replaceChildren();
    pr.copyOf = '~/cheshmeh';
    compAnswer = { folders: [mine('~/cheshmeh@laptop', 'laptop', 2), { folder: '~/cheshmeh', copy: '', mine: false, who: [], repos: repos('bbbbbbb2') }] };
    try {
      q('.proj-head')[0].querySelector('.icon-btn').click();
      global.setInterval = (fn, ms) => { if (ms === 2000) { tick = fn; ms = 1e6; } return realInterval(fn, ms); };
      q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
      global.setInterval = realInterval;
      await settle();
      const win = q('.modal').pop(), comp = q('.sy-pane', win)[1], btn = (t) => q('button', comp).find((x) => x.textContent.indexOf(t) === 0);
      q('.sy-tab', win)[1].click();
      assert.match(comp.textContent, /2 conflicts/);
      assert.match(comp.textContent, /● Live/);
      assert.ok(!btn('Refresh'));
      // nothing new: the same nodes stay (a click or a selection is never lost)
      const card = q('.sy-comp', comp)[0], what = q('.sy-pane', win)[3].firstChild;
      await ticks();
      assert.ok(q('.sy-comp', comp)[0] === card, 'card'); assert.ok(q('.sy-pane', win)[3].firstChild === what, 'what');
      // the move runs (also when it was started before this window opened): its step shows, the button waits
      liveJob = { running: true, n: 2, of: 6, step: 'Checking, moving and comparing the files', secs: 65, ok: null, why: '' };
      await ticks();
      assert.match(q('.sy-job', comp)[0].textContent, /2\/6 · Checking, moving and comparing the files…1m 5s/);
      assert.ok(btn('Working…').disabled);
      // it ends: the copy is gone, the kept list is there, nothing was pressed
      const details = nCalls('details');
      liveJob = { running: false, n: 6, of: 6, step: 'x', secs: 90, ok: true, why: '' };
      delete pr.copyOf;
      compAnswer = { folders: [mine('~/cheshmeh', '', 0)] };
      keptItems = [{ kind: 'copy', name: 'cheshmeh@laptop-20261130-101500', path: '/h/x', size: 1024, needed: false }];
      await ticks();
      assert.strictEqual(q('.sy-job', comp).length, 0);
      assert.doesNotMatch(comp.textContent, /conflicts|@laptop$/);
      assert.ok(!btn('Working…') && !btn('Move everything'));
      assert.strictEqual(q('.sy-kept', comp).length, 1);
      assert.ok(nCalls('details') > details);
      // a stop says why; a copy moved but kept is not called "Not used for 30 days"
      liveJob = { running: false, n: 5, of: 6, step: 'x', secs: 9, ok: false, why: '2 sync conflict(s)' };
      compAnswer = { folders: [mine('~/cheshmeh', '', 2), { folder: '~/cheshmeh@laptop', copy: 'laptop', mine: false, merged: true, who: [], repos: repos('aaaaaaa1') }] };
      await ticks();
      assert.match(q('.sy-job', comp)[0].textContent, /The move stopped2 sync conflict/);
      assert.ok(btn('Finish: remove this copy') && !btn('Remove this old copy…'));
      // closed: no more questions
      dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
      await settle();
      const n = nCalls('live');
      await ticks();
      assert.strictEqual(nCalls('live'), n);
    } finally {
      global.setInterval = realInterval;
      Date.now = realNow;
      compAnswer = liveJob = null;
      keptItems = [];
      delete pr.copyOf;
      document.body.querySelector('#modal-root').replaceChildren();
    }
  },

  async 'own server copy per computer: ⋯ menu switches, a push from the other computer shows a Pull notice'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const pr = global.SW.project('cheshmeh');
    pr.pcs = ['a1', 'b2'];
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    assert.ok(!q('button').find((b) => b.textContent.trim().indexOf('Back to the shared folder') === 0));
    q('button').find((b) => b.textContent.trim() === 'Own copy on the server…').click();
    await settle();
    q('.btn', q('.modal').pop()).pop().click();
    await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/own-copy/cheshmeh').pop().body, { on: true });
    document.body.querySelector('#modal-root').replaceChildren();
    pr.copyOf = '~/cheshmeh';
    global.SW.renderProjects();
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    assert.ok(!q('button').find((b) => b.textContent.trim() === 'Own copy on the server…'));
    assert.ok(q('button').find((b) => b.textContent.trim().indexOf('Back to the shared folder…') === 0));
    q('button', q('.modal').pop()).find((b) => b.textContent === 'Close').click();       // close the Sync window
    document.body.click();
    const n = () => q('.toast').filter((t) => /cheshmeh: 2 new commits pushed — click to Pull/.test(t.textContent)).length;
    global.SW.pushedNotice({ cheshmeh: { behind: 0 } }, { cheshmeh: { behind: 2 } });
    assert.strictEqual(n(), 1);
    global.SW.pushedNotice(undefined, { cheshmeh: { behind: 2 } });
    global.SW.pushedNotice({ shop: { behind: 0 } }, { shop: { behind: 3 } });
    assert.strictEqual(q('.toast').filter((t) => /shop: 3/.test(t.textContent)).length, 0, 'a project on one computer only: no notice');
    global.SW.S.settings.copyPull = 'off';
    global.SW.pushedNotice({ cheshmeh: { behind: 0 } }, { cheshmeh: { behind: 5 } });
    assert.ok(!q('.toast').some((t) => /5 new commits/.test(t.textContent)));
    delete global.SW.S.settings.copyPull;
    delete pr.copyOf; delete pr.pcs;
    q('.toast').forEach((t) => t.remove());
  },

  async 'sync details show conflicts and resolve one'() {
    document.body.querySelector('#modal-root').replaceChildren();
    // the Sync button beside Git: its mark says conflicts, a click opens the Sync window
    const pr0 = global.SW.project('cheshmeh'), keepC = pr0.sync.conflicts;
    pr0.sync.conflicts = 1;
    global.SW.renderProjects();
    const sbtn = q('.act.sync')[0];
    assert.ok(sbtn, 'Sync button beside Git');
    const acts = q('.act', sbtn.parentNode || q('.acts')[0]);
    assert.ok(acts.indexOf(sbtn) > 0 && acts[acts.indexOf(sbtn) - 1].classList.contains('git'), 'right after Git');
    assert.strictEqual(q('.gb', sbtn)[0].textContent, '!1');
    assert.ok(q('.gb', sbtn)[0].classList.contains('conflict'));
    assert.ok(!q('.gb', sbtn).some((x) => x.textContent === '⚒↑'));
    pr0.elsewhereWork = [{ name: 'desk', changes: 0, ahead: 3 }];        // another computer has work not pushed
    global.SW.renderProjects();
    const mark = q('.gb', q('.act.sync')[0]).find((x) => x.textContent === '⚒↑');
    assert.ok(mark);
    assert.match(mark.getAttribute('title'), /desk: 3 commits not pushed/);
    delete pr0.elsewhereWork;
    global.SW.renderProjects();
    sbtn.click();
    await settle();
    assert.match(q('.modal').pop().textContent, /Sync — cheshmeh/);
    q('button', q('.modal').pop()).find((b) => b.textContent === 'Close').click();
    pr0.sync.conflicts = keepC;
    global.SW.renderProjects();
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /1 conflict/);
    assert.match(q('.conf', modal)[0].textContent, /web\/app\.ts/);
    const active = q('.sy-tab', modal).find((b) => b.classList.contains('active'));
    assert.strictEqual(active.firstChild.textContent, 'Conflicts', 'opens on Conflicts when there are some');
    assert.strictEqual(q('.sy-n', active)[0].textContent, '1');
    q('button', modal).find((b) => b.textContent === 'Keep the server’s').click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/sync/cheshmeh/resolve').pop();
    assert.deepStrictEqual(post.body, { path: 'web/app.ts', keep: 'server' });
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'stars: a starred project-menu entry comes first, in every project'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const menuButtons = () => q('button', document.body.querySelector('#menu-root'));
    q('.proj-head')[0].querySelector('.icon-btn').click();
    const docker = menuButtons().find((b) => b.textContent.indexOf('Docker containers…') === 0);
    q('.star', docker)[0].click();
    let post = calls.filter((c) => c.url === '/api/settings').pop();
    assert.deepStrictEqual(post.body, { starred: ['menu:Docker containers…'] });
    // the menu is shown again with it on top, under "Starred", and not twice
    const menu = document.body.querySelector('#menu-root');
    assert.strictEqual(q('.mh', menu)[0].textContent, 'Starred');
    assert.deepStrictEqual(q('.action-section', menu).map(g => g.children[0].textContent),
      ['Starred', 'Chat & history', 'Files & editors', 'Source control & tasks', 'Terminals & commands', 'Sync & networking', 'Project settings', 'AI tools']);
    assert.ok(menuButtons().every(b => b.querySelector('.action-icon')));
    assert.strictEqual(menuButtons()[0].textContent.indexOf('Docker containers…'), 0);
    assert.strictEqual(menuButtons().filter((b) => b.textContent.indexOf('Docker containers…') === 0).length, 1);
    assert.ok(q('.star', menuButtons()[0])[0].classList.contains('on'));
    // the label changes (pause ↔ resume) but the star stays: stable id
    q('.star', menuButtons().find((b) => b.textContent.indexOf('Sync…') === 0))[0].click();
    post = calls.filter((c) => c.url === '/api/settings').pop();
    assert.deepStrictEqual(post.body, { starred: ['menu:Docker containers…', 'menu:Sync…'] });
    // unstar
    q('.star', menuButtons()[0])[0].click();
    post = calls.filter((c) => c.url === '/api/settings').pop();
    assert.deepStrictEqual(post.body, { starred: ['menu:Sync…'] });
    document.body.querySelector('#menu-root').replaceChildren();
  },

  async 'stars: drag starred menu entries to reorder (mouse: the row, finger: the grip)'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const root = document.body.querySelector('#menu-root');
    const buttons = () => q('button', root);
    const lastStars = () => calls.filter((c) => c.url === '/api/settings').pop().body.starred;
    q('.proj-head')[0].querySelector('.icon-btn').click();
    for (const label of ['Git…', 'Files']) q('.star', buttons().find((b) => b.textContent.indexOf(label) === 0))[0].click();
    // menu:Sync… (earlier test), Git…, Files — in the order they were starred
    let top = q('.starred', root);
    assert.deepStrictEqual(top.map((b) => b.getAttribute('data-star')), ['menu:Sync…', 'menu:Git…', 'menu:Files']);
    assert.strictEqual(q('.grip', top[0]).length, 1);
    top.forEach((b, i) => { b.getBoundingClientRect = () => ({ top: i * 30, bottom: i * 30 + 30, height: 30, left: 0, right: 200, width: 200 }); });
    const ev = (type, y, id, kind) => dispatchEvent({ type, clientY: y, pointerId: id, pointerType: kind, preventDefault() {} });
    // a finger on the row itself does not drag (the menu scrolls)
    top[2].dispatch('pointerdown', { button: 0, pointerId: 3, pointerType: 'touch', clientY: 75, target: top[2] });
    ev('pointermove', 5, 3, 'touch'); ev('pointerup', 5, 3, 'touch');
    assert.deepStrictEqual(lastStars(), ['menu:Sync…', 'menu:Git…', 'menu:Files']);
    // the mouse drags "Files" above "Pause / resume sync"
    top[2].dispatch('pointerdown', { button: 0, pointerId: 1, pointerType: 'mouse', clientY: 75, target: top[2] });
    ev('pointermove', 73, 1, 'mouse');                               // under 5 px: not a drag yet
    assert.ok(!top[2].classList.contains('dragging'));
    ev('pointermove', 5, 1, 'mouse');
    assert.ok(top[2].classList.contains('dragging'));
    ev('pointerup', 5, 1, 'mouse');
    assert.deepStrictEqual(lastStars(), ['menu:Files', 'menu:Sync…', 'menu:Git…']);
    top = q('.starred', root);
    assert.deepStrictEqual(top.map((b) => b.getAttribute('data-star')), ['menu:Files', 'menu:Sync…', 'menu:Git…']);
    // the click that ends a drag does not run the entry
    const n = calls.length;
    top[0].click();
    assert.ok(!calls.slice(n).some((c) => c.url.indexOf('/api/fs/') === 0));
    assert.ok(root.children.length > 0, 'menu still open');
    // a finger drags by the grip
    top.forEach((b, i) => { b.getBoundingClientRect = () => ({ top: i * 30, bottom: i * 30 + 30, height: 30, left: 0, right: 200, width: 200 }); });
    const grip = q('.grip', top[0])[0];
    top[0].dispatch('pointerdown', { button: 0, pointerId: 4, pointerType: 'touch', clientY: 10, target: grip });
    ev('pointermove', 80, 4, 'touch'); ev('pointerup', 80, 4, 'touch');
    assert.deepStrictEqual(lastStars(), ['menu:Sync…', 'menu:Git…', 'menu:Files']);
    root.replaceChildren();
    await new Promise((r) => setTimeout(r, 450));
  },

  async 'stars: a dragged order in Ctrl+Shift+P is kept, other stars keep their places'() {
    for (let i = 0; i < 10; i++) dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    document.body.querySelector('#modal-root').replaceChildren();
    document.getElementById('btn-palette').click();
    const pal = q('.modal').pop();
    const lastStars = () => calls.filter((c) => c.url === '/api/settings').pop().body.starred;
    const row = (label) => q('.res', pal).find((r) => r.textContent.indexOf(label) === 0);
    q('.star', row('cheshmeh: files'))[0].click();
    q('.star', row('cheshmeh: server terminal'))[0].click();
    let top = q('.starred', pal);
    assert.deepStrictEqual(top.map((r) => r.getAttribute('data-star')), ['cmd:cheshmeh: files', 'cmd:cheshmeh: server terminal']);
    top.forEach((b, i) => { b.getBoundingClientRect = () => ({ top: i * 30, bottom: i * 30 + 30, height: 30, left: 0, right: 200, width: 200 }); });
    top[1].dispatch('pointerdown', { button: 0, pointerId: 9, pointerType: 'mouse', clientY: 45, target: top[1] });
    dispatchEvent({ type: 'pointermove', clientY: 3, pointerId: 9, preventDefault() {} });
    dispatchEvent({ type: 'pointerup', clientY: 3, pointerId: 9 });
    // menu stars stay where they were in the list, only the two commands swapped
    assert.deepStrictEqual(lastStars(), ['menu:Sync…', 'menu:Git…', 'menu:Files', 'cmd:cheshmeh: server terminal', 'cmd:cheshmeh: files']);
    assert.strictEqual(q('.res', pal)[0].textContent.indexOf('cheshmeh: server terminal'), 0);
    q('.star', row('cheshmeh: server terminal'))[0].click();                // unstar both again
    q('.star', row('cheshmeh: files'))[0].click();
    assert.deepStrictEqual(lastStars(), ['menu:Sync…', 'menu:Git…', 'menu:Files']);
    dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 450));                            // clicks right after a drag are ignored
  },

  async 'stars: starred commands come first in Ctrl+Shift+P, also when filtering'() {
    for (let i = 0; i < 10; i++) dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });   // earlier tests' dialogs
    document.body.querySelector('#modal-root').replaceChildren();
    document.getElementById('btn-palette').click();
    let pal = q('.modal').pop();
    const files = q('.res', pal).find((r) => r.textContent.indexOf('cheshmeh: files') === 0);
    const n = calls.length;
    q('.star', files)[0].click();
    assert.ok(!calls.slice(n).some((c) => c.url === '/api/sessions'));          // starring does not run it
    assert.ok(q('.modal').pop() === pal);                                         // palette stays open
    assert.strictEqual(q('.res', pal)[0].textContent.indexOf('cheshmeh: files'), 0);
    assert.ok(q('.res', pal)[0].classList.contains('last-star'));
    const tabRow = q('.res', pal).find((r) => /tab$/.test(r.textContent));
    if (tabRow) assert.ok(q('.star', tabRow)[0].classList.contains('none'));    // open tabs: no star
    const inp = q('input', pal)[0];
    inp.value = 'cheshmeh'; inp.dispatch('input');
    assert.strictEqual(q('.res', pal)[0].textContent.indexOf('cheshmeh: files'), 0);
    const lastStars = () => calls.filter((c) => c.url === '/api/settings').pop().body.starred;
    assert.ok(lastStars().indexOf('cmd:cheshmeh: files') >= 0);
    q('.star', q('.res', pal)[0])[0].click();                                      // unstar
    assert.ok(lastStars().indexOf('cmd:cheshmeh: files') < 0);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'not synced: edit the list, add the defaults, save'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    q('.ign-edit', q('.modal').pop())[0].click();
    await settle();
    const modal = q('.modal').pop();
    const ta = q('textarea', modal)[0];
    assert.strictEqual(ta.value, 'node_modules');
    ta.value = 'node_modules\n  *.log , /tmp\n';
    q('button', modal).find((b) => b.textContent === 'Add defaults').click();
    assert.strictEqual(ta.value, 'node_modules\n*.log\n/tmp\ndist');
    q('.btn.primary', modal).pop().click();
    await settle();
    // step 2: what the new entries name already, per side; nothing deleted unless ticked
    assert.ok(!calls.some((c) => c.url === '/api/sync/cheshmeh/ignores'));
    assert.match(modal.textContent, /On the server — 1 found · 2\.0 KB/);
    assert.match(modal.textContent, /web\/dist\//);
    assert.match(modal.textContent, /On this machine.*Nothing there/);
    const boxes = q('input', modal).filter((i) => i.getAttribute('type') === 'checkbox');
    assert.strictEqual(boxes.length, 1);
    boxes[0].checked = true; boxes[0].dispatch('change');
    const save = q('.btn.primary', modal).pop();
    assert.strictEqual(save.textContent, 'Save and delete');
    save.click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/sync/cheshmeh/ignores').pop();
    assert.deepStrictEqual(post.body, { ignores: ['node_modules', '*.log', '/tmp', 'dist'], delete: { server: ['web/dist'] }, winner: '' });
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'not synced: removing an entry saves at once, nothing to delete'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    q('.ign-edit', q('.modal').pop())[0].click();
    await settle();
    const modal = q('.modal').pop();
    q('textarea', modal)[0].value = '';
    const n = calls.length;
    q('.btn.primary', modal).pop().click();
    await settle();
    assert.ok(!calls.slice(n).some((c) => c.url.indexOf('/preview') > 0));
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/sync/cheshmeh/ignores').pop().body, { ignores: [], delete: {}, winner: '' });
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'toasts: the same message again is one toast with ×N; × closes it without its click action'() {
    const box = document.body.querySelector('#toasts');
    box.replaceChildren();
    let clicked = 0;
    const t = global.SW.toast('cheshmeh: sync paused', 'err', { sticky: true, onclick: () => clicked++ });
    global.SW.toast('cheshmeh: sync paused', 'err', { sticky: true });
    global.SW.toast('cheshmeh: sync paused', 'err', { sticky: true });
    global.SW.toast('aista: sync paused', 'err', { sticky: true });
    assert.strictEqual(box.children.length, 2);
    assert.strictEqual(t.querySelector('.toast-n').textContent, '×3');
    t.querySelector('.toast-x').click();
    assert.strictEqual(clicked, 0);
    assert.strictEqual(box.children.length, 1);
    box.replaceChildren();
  },

  async 'sync guard: the pause reason shows in Sync details; Resume anyway asks, then approves'() {
    document.body.querySelector('#modal-root').replaceChildren();
    guardAlert = { kind: 'marker', reason: 'The folder on this computer lost its .simab-root (disk not mounted?)', t: 1 };
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    const md = q('.modal').pop();
    assert.match(md.textContent, /Paused by the sync guard: The folder on this computer lost its \.simab-root/);
    const n0 = calls.length;
    q('button', md).find((b) => b.textContent === 'Check again').click();      // a normal resume: the guard checks again
    await settle();
    assert.ok(calls.slice(n0).some((c) => c.url === '/api/sync/cheshmeh/resume' && c.method === 'POST'));
    assert.ok(!calls.slice(n0).some((c) => c.url === '/api/sync/cheshmeh/approve'));
    q('button', md).find((b) => b.textContent === 'Resume anyway…').click();
    await settle();
    const ask = q('.modal').pop();
    assert.match(ask.textContent, /Resume cheshmeh\?/);
    assert.match(ask.textContent, /snapshot of the server folder/);
    const n = calls.length;
    q('button', ask).find((b) => b.textContent === 'Resume anyway').click();
    await settle();
    assert.ok(calls.slice(n).some((c) => c.url === '/api/sync/cheshmeh/approve' && c.method === 'POST'));
    guardAlert = null;
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'sync details: sync mode selector shows current mode and can change it'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle(); await settle();
    const modal = q('.modal').pop();
    assert.ok(modal, 'modal opened');
    const sel = modal.querySelector('.inl-sel');
    assert.ok(sel, 'sync mode select exists');
    const opts = q('option', sel);
    assert.ok(opts.length >= 3, 'has at least 3 options');
    // default mode — option with value two-way should exist
    assert.ok(opts.some((o) => o.value === 'two-way'), 'two-way option present');
    // change to local-primary
    sel.value = 'local-primary';
    sel.dispatch('change');
    await settle();
    assert.ok(calls.some((c) => c.url === '/api/sync/cheshmeh/mode' && c.method === 'POST' && c.body.mode === 'local-primary'), 'POST mode called');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'quit with work the other computers cannot see: warns first, lists it, Git… opens'() {
    document.body.querySelector('#modal-root').replaceChildren();
    const pr = global.SW.project('cheshmeh'), keepG = global.SW.S.git, keepPcs = pr.pcs;
    pr.pcs = ['a1', 'b2'];
    global.SW.S.git = Object.assign({}, keepG, { cheshmeh: { changes: 2, ahead: 1, behind: 0 } });
    assert.deepStrictEqual(global.SW.pendingWork().map((x) => x.text), ['cheshmeh: 2 files not committed, 1 commit not pushed']);
    pr.pcs = ['a1'];                                    // on one computer only: nothing to warn about
    assert.strictEqual(global.SW.pendingWork().length, 0);
    pr.pcs = ['a1', 'b2'];
    global.SW.quitApp();
    const md = q('.modal').pop();
    assert.match(md.textContent, /Your other computers will not see this work/);
    assert.ok(q('button', md).find((b) => b.textContent === 'Quit anyway'));
    q('button', md).find((b) => b.textContent === 'Cancel').click();
    assert.ok(!calls.some((c) => c.url === '/api/quit'));
    global.SW.S.git = keepG; pr.pcs = keepPcs;
    document.body.querySelector('#modal-root').replaceChildren();
  },
  async 'Resume in the Sync window: a refusal stays in the window, not only a toast'() {
    document.body.querySelector('#modal-root').replaceChildren();
    syncPaused = true; resumeError = 'mutagen: unable to connect to beta';
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    const md = q('.modal').pop();
    q('button', md).find((b) => b.textContent === 'Resume sync').click();
    await settle(); await settle();
    assert.match(q('.sy-pane', md)[0].textContent, /Could not resume: mutagen: unable to connect to beta/);
    assert.ok(q('button', q('.sy-pane', md)[0]).find((b) => b.textContent === 'Resume sync'), 'can be tried again');
    syncPaused = false; resumeError = '';
    q('button', md).find((b) => b.textContent === 'Close').click();
  },

  async 'sync details: Edit… opens the not-synced list'() {
    document.body.querySelector('#modal-root').replaceChildren();
    q('.proj-head')[0].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim().indexOf('Sync…') === 0).click();
    await settle();
    q('.ign-edit', q('.modal').pop())[0].click();
    await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Not synced — cheshmeh/);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'a new version shows a notice; clicking updates in place'() {
    await new Promise((r) => setTimeout(r, 3200));          // first check runs 3 s after start
    await settle();
    const note = document.body.querySelector('#update-note');
    assert.ok(!note.classList.contains('hidden'));
    assert.strictEqual(note.textContent, 'Update to 10.0.0');
    document.body.querySelector('#modal-root').replaceChildren();
    note.click();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /faster/);
    q('.btn.primary', modal).pop().click();
    await settle();
    assert.ok(calls.some((c) => c.url === '/api/update' && c.method === 'POST'));
    assert.ok(q('.stale').some((e) => /Updating to 10\.0\.0/.test(e.textContent)));
  },

  async 'when the app is unreachable: one notice, no toast storm, back by itself'() {
    const toastsBefore = q('.toast').length;
    offline = true;
    await refreshFromOutside();
    await settle();
    const lost = q('.conn-lost');
    assert.strictEqual(lost.length, 1);
    assert.match(lost[0].textContent, /Lost connection to the app/);
    assert.strictEqual(q('.toast').length, toastsBefore, 'no "Failed to fetch" toasts');
    offline = false;
    await new Promise((r) => setTimeout(r, 2300));
    await settle();
    assert.strictEqual(q('.conn-lost').length, 0, 'gone when the app is back');
  },

  async 'Files tab: tree with git marks, file view, changes, Ask Claude, find file'() {
    const before = calls.length;
    q('.act.more')[0].click();
    const it = q('button').find((b) => b.textContent.trim() === 'Files');
    assert.ok(it && !it.disabled, 'Files in the project menu');
    it.click();
    await settle();
    const post = calls.slice(before).find((c) => c.method === 'POST' && c.url === '/api/sessions');
    assert.deepStrictEqual([post.body.kind, post.body.project], ['files', 'cheshmeh']);
    const tab = global.SW.S.active;
    assert.ok(tab.isFiles);
    const rows = () => q('.ft-row', tab.pane);
    const names = () => rows().map((r) => r.querySelector('.ft-name').textContent);
    assert.deepStrictEqual(names(), ['cheshmeh-web-app', 'node_modules', 'README.md']);
    assert.ok(rows()[1].classList.contains('ignored'));
    // the repository folder has changes inside (from the git status of cheshmeh-web-app)
    assert.ok(rows()[0].classList.contains('changed-in'));
    assert.strictEqual(q('.files-git', tab.pane)[0].textContent, '⎇ 2');
    // open folders: the git code shows on the file itself
    rows()[0].click(); await settle();
    rows().find((r) => r.textContent.indexOf('api') >= 0).click(); await settle();
    assert.deepStrictEqual(names(), ['cheshmeh-web-app', 'api', 'main.go', 'web', 'node_modules', 'README.md']);
    const main = rows()[2];
    assert.ok(main.classList.contains('changed') && main.classList.contains('cM'));
    assert.strictEqual(main.querySelector('.gcode').textContent, 'M');
    assert.match(localStorage.getItem('sw-files:cheshmeh'), /cheshmeh-web-app\/api/);
    // the file, read-only, with line numbers
    main.click(); await settle();
    assert.ok(calls.some((c) => c.url === '/api/fs/cheshmeh/read?path=' + encodeURIComponent('cheshmeh-web-app/api/main.go')));
    // like VS Code: a last empty line after the final newline
    assert.strictEqual(q('.ft-nums', tab.pane)[0].textContent, '1\n2\n3');
    assert.strictEqual(q('.ft-text', tab.pane)[0].textContent, 'line one\nسلام\n\n');
    // opened from a chat at a line: the caret is on it
    await tab.openAt('cheshmeh-web-app/api/main.go', 2); await settle();
    assert.strictEqual(q('.ft-input', tab.pane)[0].selectionStart, 'line one\n'.length);
    // edited right there: a see-through textarea over the coloured text, no Edit / Cancel mode
    {
      const ta = q('.ft-input', tab.pane)[0];
      assert.strictEqual(ta.value, 'line one\nسلام\n');
      const hb = () => q('button', tab.vhead).map((b) => b.textContent);
      assert.ok(!hb().includes('Edit') && !hb().includes('Save'));
      ta.value = 'func x() {';
      ta.selectionStart = ta.selectionEnd = ta.value.length;
      ta.dispatch('keydown', { key: 'Enter' });          // keeps the indent, one more after "{"
      assert.strictEqual(ta.value, 'func x() {\n\t');
      assert.strictEqual(q('.ft-nums', tab.pane)[0].textContent, '1\n2');
      assert.ok(q('.t-k', q('.ft-text', tab.pane)[0]).some((s) => s.textContent === 'func'));
      assert.ok(hb().includes('Save') && hb().includes('Revert'));
      assert.match(q('.files-path', tab.vhead)[0].textContent, / •$/);
      ta.dispatch('keydown', { key: 's', ctrlKey: true }); await settle();
      const w = calls.filter((c) => c.url === '/api/fs/cheshmeh/write').pop();
      assert.deepStrictEqual([w.body.path, w.body.text], ['cheshmeh-web-app/api/main.go', 'func x() {\n\t']);
      assert.ok(!hb().includes('Save'));
      // a quiet refresh never wipes what you are typing
      ta.value += 'y'; ta.dispatch('input'); tab.refresh(true); await settle();
      assert.strictEqual(q('.ft-input', tab.pane)[0], ta);
      const conf0 = window.confirm; window.confirm = () => true;
      q('button', tab.vhead).find((b) => b.textContent === 'Revert').click(); await settle();
      assert.strictEqual(q('.ft-input', tab.pane)[0].value, 'func x() {\n\t');
      window.confirm = conf0;
    }
    // VS Code look: coloured icons (folder shape / badge per type), indent guides, chevrons, coloured code
    assert.strictEqual(main.querySelector('.ft-file').textContent, 'GO');
    assert.strictEqual(rows()[0].querySelectorAll('.ft-guide').length, 0);
    assert.strictEqual(main.querySelectorAll('.ft-guide').length, 2);
    assert.ok(rows()[0].querySelector('.ft-folder').classList.contains('open'));
    assert.ok(rows()[4].querySelector('.ft-folder').style.cssText.indexOf('#8bc34a') >= 0);
    assert.strictEqual(rows()[5].querySelector('.ft-file').textContent, 'ℹ');
    {
      const T = global.SW.codeTokens;
      const go = 'package main\n// hi\nfunc Run(s string) error { return fmt.Errorf("x %d", 42) }';
      const t = T(go, 'a/b.go');
      assert.strictEqual(t.map((x) => x[1]).join(''), go);
      const cls = (w) => (t.find((x) => x[1] === w) || [])[0];
      assert.deepStrictEqual([cls('package'), cls('// hi'), cls('func'), cls('Run'), cls('string'), cls('"x %d"'), cls('42'), cls('return'), cls('Errorf')],
        ['t-x', 't-c', 't-k', 't-f', 't-k', 't-s', 't-n', 't-x', 't-f']);
      const j = T('{"a": "b", "n": 1.5, "t": true}', 'x.json');
      assert.deepStrictEqual(j.filter((x) => x[0]).map((x) => x[0] + ' ' + x[1]), ['t-a "a"', 't-s "b"', 't-a "n"', 't-n 1.5', 't-a "t"', 't-k true']);
      const html = '<div class="a">hi<!-- c --></div>';
      const ht = T(html, 'i.html');
      assert.strictEqual(ht.map((x) => x[1]).join(''), html);
      assert.deepStrictEqual(ht.filter((x) => x[0]).map((x) => x[0] + ' ' + x[1]), ['t-p <', 't-k div', 't-a class', 't-s "a"', 't-p >', 't-c <!-- c -->', 't-p </', 't-k div', 't-p >']);
      const py = 'def f(x):\n    """doc\n"""\n    return x # c';
      const pt = T(py, 'a.py');
      assert.strictEqual(pt.map((x) => x[1]).join(''), py);
      assert.ok(pt.some((x) => x[0] === 't-s' && x[1] === '"""doc\n"""') && pt.some((x) => x[0] === 't-c' && x[1] === '# c'));
      assert.deepStrictEqual(T('plain', 'notes'), [['', 'plain']]);
      const md = T('# Title\nsome `code` and **bold**', 'r.md');
      assert.deepStrictEqual(md.filter((x) => x[0]).map((x) => x[0]), ['t-h', 't-s', 't-b']);
    }
    assert.ok(tab.body.classList.contains('viewing'));
    // its changes: the diff of the right repository and path
    q('button', tab.vhead).find((b) => b.textContent === 'Changes').click(); await settle();
    const diff = calls.filter((c) => c.url.startsWith('/api/git/cheshmeh/diff')).pop();
    assert.match(diff.url, /repo=cheshmeh-web-app&where=local&path=api%2Fmain\.go&untracked=0/);
    assert.ok(q('.gl', tab.pane).some((l) => l.classList.contains('add')));
    // Ask Claude: a chat opens with @path in the message box
    q('button', tab.vhead).find((b) => b.textContent === 'Ask Claude').click(); await settle();
    const chat = global.SW.S.active;
    assert.ok(chat.isChat, 'a Claude chat opened');
    assert.strictEqual(chat.ta.value, '@cheshmeh-web-app/api/main.go ');
    // again: at the caret, not at the end; the caret lands right after it
    chat.ta.dispatch('focus');
    chat.ta.value = 'fix and test';
    chat.ta.setSelectionRange(3, 3);
    await global.SWFiles.askClaude('cheshmeh', 'a.go');
    assert.strictEqual(chat.ta.value, 'fix @a.go and test');
    assert.strictEqual(chat.ta.selectionStart, 'fix @a.go '.length);
    await global.SWFiles.askClaude('cheshmeh', 'b.go');
    assert.strictEqual(chat.ta.value, 'fix @a.go @b.go and test', 'a second file goes after the first');
    // opening Files again goes back to the same tab
    const n = calls.length;
    global.SW.openSession({ kind: 'files', project: 'cheshmeh' }); await settle();
    assert.strictEqual(global.SW.S.active, tab);
    assert.ok(!calls.slice(n).some((c) => c.url === '/api/sessions'));
    // find file
    tab.filter.value = 'x.t';
    tab.filter.dispatch('input'); await settle();
    assert.deepStrictEqual(rows().map((r) => r.querySelector('.ft-name').textContent), ['x.ts']);
    assert.ok(rows()[0].classList.contains('cU'), 'conflict marked in the results too');
    tab.filter.dispatch('keydown', { key: 'Enter' }); await settle();
    assert.strictEqual(tab.file.path, 'cheshmeh-web-app/web/x.ts');
    assert.strictEqual(tab.filter.value, '');
    // drop files from the computer onto a folder: one request each, to that folder only, with X-SW
    const up = () => calls.filter((c) => c.url.startsWith('/api/fs/cheshmeh/upload'));
    const upBefore = up().length;
    let stopped = false;
    const folder = rows().find((r) => r.querySelector('.ft-name').textContent === 'cheshmeh-web-app');
    folder.dispatch('drop', { dataTransfer: { files: [{ name: 'a.txt', size: 3 }, { name: 'b.txt', size: 4 }], items: [] }, stopPropagation() { stopped = true; } });
    await settle(); await settle();
    const sent = up().slice(upBefore);
    assert.ok(stopped, 'the drop does not reach the whole tree too (it uploaded everything twice)');
    assert.deepStrictEqual(sent.map((c) => c.url), ['a.txt', 'b.txt'].map((n) => '/api/fs/cheshmeh/upload?path=cheshmeh-web-app&name=' + n));
    assert.strictEqual(sent[0].headers['X-SW'], '1');
    assert.strictEqual(typeof sent[0].headers['X-Token'], 'string');
    assert.ok(q('.toast').some((t) => t.textContent === 'Uploaded 2 files to cheshmeh-web-app/'));
    assert.ok(!q('.toast').some((t) => /^Uploading/.test(t.textContent)), 'the Uploading… note goes away');
    // a folder dropped (no bytes in the browser) and a server error: said, not silent
    tab.tree.dispatch('drop', { dataTransfer: { files: [{ name: 'pics', size: 0 }, { name: 'bad.bin', size: 1 }], items: [{ webkitGetAsEntry: () => ({ isDirectory: true, name: 'pics' }) }, { webkitGetAsEntry: () => ({ isDirectory: false, name: 'bad.bin' }) }] } });
    await settle(); await settle();
    assert.deepStrictEqual(up().slice(upBefore + 2).map((c) => c.url), ['/api/fs/cheshmeh/upload?path=&name=bad.bin']);
    assert.ok(q('.toast').some((t) => t.textContent === 'Folders cannot be uploaded: pics'));
    assert.ok(q('.toast').some((t) => t.textContent === 'Upload failed — bad.bin: folder not found'));
    // closing never asks (nothing runs)
    const tabsBefore = global.SW.S.tabs.length;
    global.SW.closeTab(tab); await settle();
    assert.strictEqual(global.SW.S.tabs.length, tabsBefore - 1);
    assert.strictEqual(q('.modal').length, 0);
    global.SW.closeTab(chat, true); await settle();
  },

  async 'sidebar width can be dragged with a finger (pointer events), not only a mouse'() {
    const rz = document.body.querySelector('#resizer');
    const ev = (type, x, id) => global.dispatchEvent({ type, clientX: x, clientY: 10, pointerId: id, pointerType: 'touch' });
    rz.dispatch('pointerdown', { button: 0, pointerId: 7, pointerType: 'touch', clientX: 230, clientY: 10 });
    ev('pointermove', 900, 8);                                  // another finger: ignored
    assert.notStrictEqual(document.documentElement.style['--side'], '480px');
    ev('pointermove', 320, 7);
    assert.strictEqual(document.documentElement.style['--side'], '320px');
    ev('pointerup', 320, 7);
    assert.strictEqual(localStorage.getItem('sw-side'), '320');
    ev('pointermove', 400, 7);                                  // after lifting the finger nothing moves
    assert.strictEqual(document.documentElement.style['--side'], '320px');
    const css = fs.readFileSync(path.join(ROOT, 'gui/static/app.css'), 'utf8');
    assert.match(css, /#resizer \{[^}]*touch-action: none/);
    assert.match(css, /\.gutter \{[^}]*touch-action: none/);
  },

  async 'a drag let go outside the window ends anyway; a stuck drag never blocks selecting text'() {
    const rz = document.body.querySelector('#resizer');
    const ev = (type, x, extra) => global.dispatchEvent(Object.assign({ type, clientX: x, clientY: 10, pointerId: 3, pointerType: 'mouse' }, extra || {}));
    rz.dispatch('pointerdown', { button: 0, pointerId: 3, pointerType: 'mouse', clientX: 230, clientY: 10 });
    ev('pointermove', 300, { buttons: 1 });
    assert.strictEqual(document.documentElement.style['--side'], '300px');
    ev('pointermove', 400, { buttons: 0 });          // the button came up outside the window: no pointerup came
    assert.strictEqual(localStorage.getItem('sw-side'), '300');
    assert.ok(!rz.classList.contains('drag'));
    ev('pointermove', 450, { buttons: 1 });
    assert.strictEqual(document.documentElement.style['--side'], '300px', 'nothing moves after it ended');
    // the window lost focus mid-drag: ended too
    rz.dispatch('pointerdown', { button: 0, pointerId: 3, pointerType: 'mouse', clientX: 300, clientY: 10 });
    global.dispatchEvent({ type: 'blur' });
    ev('pointermove', 350, { buttons: 1 });
    assert.strictEqual(document.documentElement.style['--side'], '300px');
    // a class left from an older stuck drag: the next press clears it (text can be selected again)
    document.body.classList.add('resizing-h', 'star-drag');
    document.dispatch('pointerdown');
    assert.ok(!document.body.classList.contains('resizing-h') && !document.body.classList.contains('star-drag'));
  },

  async 'a project can be renamed (shown name only)'() {
    const shop = state.projects[1];
    q('.proj-head')[1].querySelector('.icon-btn').click();
    q('button').find((b) => b.textContent.trim() === 'Rename…').click();
    await settle();
    const md = q('.modal').pop();
    const inp = q('.inp', md).pop();
    assert.strictEqual(inp.value, 'shop');
    inp.value = 'فروشگاه';
    q('button', md).find((b) => b.textContent === 'Save').click();
    await settle();
    const post = calls.filter((c) => c.url === '/api/title/shop').pop();
    assert.deepStrictEqual(post.body, { title: 'فروشگاه' });
    shop.title = 'فروشگاه';
    global.SW.renderProjects();
    assert.ok(q('.proj-name').some((n) => n.textContent.indexOf('فروشگاه') === 0), 'the new name is shown');
    assert.ok(q('.proj-head').some((x) => /name: shop/.test(x.getAttribute('title') || x.title || '')), 'the real name in the tooltip');
    delete shop.title;
    global.SW.renderProjects();
  },

  async 'project groups: ⋯ → Group… a vertical tab beside the list, All by default'() {
    const SW = global.SW;
    document.body.querySelector('#modal-root').replaceChildren();
    q('.act.more')[1].click();                             // shop's ⋯
    q('button').find((b) => b.textContent.trim().indexOf('Group…') === 0).click(); await settle();
    const modal = q('.modal').pop();
    modal.querySelector('input').value = 'Clients';
    q('.btn.primary', modal).pop().click(); await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/group/shop').pop().body, { group: 'Clients' });
    assert.strictEqual(SW.project('shop').group, 'Clients');
    const tabs = q('.pg-tab');
    assert.deepStrictEqual(tabs.map((t) => t.querySelector('.pg-label').textContent), ['All', 'Clients', '+'], 'All first, then one vertical tab per group, + at the bottom');
    assert.ok(tabs[0].classList.contains('on'), 'All is the default tab');
    assert.strictEqual(q('.proj').length, 2, 'All shows every project');
    assert.ok(/--gc:#/.test(tabs[1].getAttribute ? tabs[1].getAttribute('style') || tabs[1].style.cssText : tabs[1].style.cssText), 'the group has its own colour');
    tabs[1].click(); await settle();
    assert.strictEqual(localStorage.getItem('sw-group-tab'), 'Clients');
    assert.deepStrictEqual(q('.proj').map((x) => x.dataset.proj), ['shop'], 'a group tab shows only its projects');
    q('.pg-tab')[0].click(); await settle();
    assert.strictEqual(q('.proj').length, 2);
    // drag a project between groups: onto a group tab, onto All (out of its group), onto + (a new group)
    const root = document.body.querySelector('#projects');
    const tabOf = (label) => q('.pg-tab').find((t) => t.querySelector('.pg-label').textContent === label);
    const projOf = (name) => q('.proj').find((x) => x.dataset.proj === name);
    const dt = { setData() {}, effectAllowed: '' };
    const drag = async (name, onto) => {
      root.dispatch('dragstart', { target: projOf(name).querySelector('.proj-head'), dataTransfer: dt });
      root.dispatch('dragover', { target: onto.querySelector('.pg-label') });
      assert.ok(onto.classList.contains('drop-in'), 'the tab lights up under the dragged project');
      root.dispatch('drop', { target: onto.querySelector('.pg-label') });
      root.dispatch('dragend', {});
      await settle();
    };
    const other = q('.proj').map((x) => x.dataset.proj).find((n) => n !== 'shop');
    await drag(other, tabOf('Clients'));
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/group/' + other).pop().body, { group: 'Clients' });
    assert.strictEqual(SW.project(other).group, 'Clients');
    await drag(other, tabOf('All'));
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/group/' + other).pop().body, { group: '' }, 'All takes it out of its group');
    await drag(other, tabOf('+'));
    let md = q('.modal').pop();
    md.querySelector('input').value = '  Side   jobs ';
    q('.btn.primary', md).pop().click(); await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/group/' + other).pop().body, { group: 'Side jobs' }, 'dropped on +: a new group with it');
    assert.strictEqual(localStorage.getItem('sw-group-tab'), 'Side jobs');
    // + clicked: an empty group tab (kept in this browser until a project is put in it)
    tabOf('+').click(); await settle();
    md = q('.modal').pop();
    md.querySelector('input').value = 'Later';
    q('.btn.primary', md).pop().click(); await settle();
    assert.ok(tabOf('Later'), 'the new empty group has its tab');
    assert.strictEqual(tabOf('Later').querySelector('.pg-n').textContent, '0');
    assert.strictEqual(localStorage.getItem('sw-group-tab'), 'Later');
    assert.ok(JSON.parse(localStorage.getItem('sw-new-groups')).includes('Later'), 'kept in this browser');
    tabOf('All').click(); await settle();
    await drag('shop', tabOf('Later'));
    assert.strictEqual(SW.project('shop').group, 'Later');
    // shop was the last one of Clients: the group stays (empty), it never vanishes by itself
    assert.ok(tabOf('Clients'), 'Clients is still there after its last project moved out');
    assert.strictEqual(tabOf('Clients').querySelector('.pg-n').textContent, '0');
    // a refresh that comes back with an older list (no group yet) does not make Later vanish
    const was = SW.project('shop').group;
    delete SW.project('shop').group; SW.renderProjects();
    assert.ok(tabOf('Later'), 'Later survives a stale list');
    SW.project('shop').group = was;
    // Mac: a refresh asked before the move answers after it with the old list — dropped, no jump back
    global.holdProjects = true;
    const slow = SW.refreshProjects();
    const release = global.holdProjects;
    global.holdProjects = null;
    await drag(other, tabOf('Later'));
    release(); await slow; await settle();
    assert.strictEqual(SW.project(other).group, 'Later', 'the stale answer did not move it back');
    assert.ok(projOf(other), 'still shown under Later');
    // Ungroup removes a group for good
    tabOf('Clients').dispatch('contextmenu', { preventDefault() {} }); await settle();
    q('button').find((b) => b.textContent.trim() === 'Ungroup').click(); await settle();
    assert.ok(!tabOf('Clients'), 'Ungroup: gone');
    localStorage.setItem('sw-group-tab', ''); localStorage.setItem('sw-new-groups', '[]');
    state.projects.forEach((p) => { delete p.group; });
    delete SW.project(other).group;
    delete SW.project('shop').group;
    SW.renderProjects();
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'closing a working chat: close only the tab, or stop it'() {
    const SW = global.SW;
    const open = async () => { await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle(); const t = SW.S.active; t.busy = true; return t; };
    let chat = await open();
    SW.closeTab(chat); await settle();
    let md = q('.modal').pop();
    assert.match(md.textContent, /still working/);
    q('button', md).find((b) => b.textContent === 'Close tab, keep working').click(); await settle();
    assert.ok(SW.S.tabs.indexOf(chat) < 0, 'the tab is closed');
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === '/api/sessions/' + chat.id + '?keep=1'), 'Claude keeps working');
    chat = await open();
    const sent = [];
    chat.send = (m) => { sent.push(m); return true; };
    SW.closeTab(chat); await settle();
    q('button', q('.modal').pop()).find((b) => b.textContent === 'Stop it').click();
    await new Promise((r) => setTimeout(r, 450)); await settle();
    assert.deepStrictEqual(sent, [{ t: 'interrupt' }]);
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === '/api/sessions/' + chat.id), 'closed');
  },

  async 'chat tree: a started chat lives inside its parent (no tab of its own), Minimize goes back, closing the parent closes it too'() {
    const SW = global.SW;
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const parent = SW.S.active;
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const child = SW.S.active;
    SW.nestTab(child, parent);
    assert.strictEqual(child.nestParent, parent);
    assert.ok(child.el.classList.contains('nested-tab'), 'its tab button is hidden');
    assert.ok(parent.el.classList.contains('active'), 'shown inside the parent: the parent tab stays lit');
    const bar = child.pane.querySelector('.nest-bar');
    assert.ok(bar, 'a bar with Minimize on top of the child');
    q('button', bar).find((b) => /Minimize/.test(b.textContent)).click(); await settle();
    assert.strictEqual(SW.S.active, parent, 'Minimize shows the parent again');
    assert.ok(child.pane.classList.contains('hidden-pane'));
    SW.closeTab(parent, true); await settle();
    assert.ok(SW.S.tabs.indexOf(child) < 0, 'parent closed: its chat is closed with it, no tab pops up');
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url === '/api/sessions/' + child.id + '?keep=1'), 'the child keeps working on the server');
  },

  async 'chat tree: a chat with parentRelay opens inside its parent on any device, whichever tab comes first'() {
    const SW = global.SW;
    await SW.openSession({ kind: 'chat', project: 'cheshmeh', relay: 'aaaaaaaaaaaaaaaa' }); await settle();
    const parent = SW.S.active;
    await SW.openSession({ kind: 'chat', project: 'cheshmeh', relay: 'bbbbbbbbbbbbbbbb', parentRelay: 'aaaaaaaaaaaaaaaa' }, { background: true }); await settle();
    const kid = SW.S.tabs.find((t) => t.info.spec.relay === 'bbbbbbbbbbbbbbbb');
    assert.strictEqual(kid.nestParent, parent, 'the child is nested, no tab of its own');
    await SW.openSession({ kind: 'chat', project: 'cheshmeh', relay: 'dddddddddddddddd', parentRelay: 'cccccccccccccccc' }, { background: true }); await settle();
    const kid2 = SW.S.tabs.find((t) => t.info.spec.relay === 'dddddddddddddddd');
    assert.ok(!kid2.nestParent, 'parent not open yet: own tab');
    await SW.openSession({ kind: 'chat', project: 'cheshmeh', relay: 'cccccccccccccccc' }); await settle();
    assert.strictEqual(kid2.nestParent && kid2.nestParent.info.spec.relay, 'cccccccccccccccc', 'parent came later: the child goes inside it');
    [kid, kid2, kid2.nestParent, parent].forEach((t) => SW.closeTab(t, true)); await settle();
  },

  async 'tab drag: a gap opens where the tab lands, the tab moves there on drop'() {
    const SW = global.SW, S = SW.S;
    for (let i = 0; i < 3; i++) { await SW.openSession({ kind: 'shell', where: 'local', project: '' }); await settle(); }
    const g = S.active.group;
    const [a, b, c] = g.tabs.slice(-3);
    const place = () => g.tabs.forEach((t, k) => { t.el.getBoundingClientRect = () => ({ left: k * 100, top: 0, width: 100, height: 30, right: k * 100 + 100, bottom: 30 }); });
    place();
    const dt = { data: {}, types: ['text/plain', 'application/x-sw-tab'], setData(k, v) { this.data[k] = v; }, getData(k) { return this.data[k]; }, setDragImage() { this.img = true; } };
    a.el.dispatch('dragstart', { dataTransfer: dt, clientX: 10, clientY: 5 });
    assert.ok(dt.img, 'the tab itself is the drag picture');
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(a.el.classList.contains('drag-src'), 'the tab leaves its place');
    const gapEl = () => g.tabsEl.children.find((x) => x.classList.contains('tab-gap'));
    assert.ok(gapEl(), 'a gap in its place');
    const n = g.tabs.length, ai = g.tabs.indexOf(a);
    // over the right half of c: the gap goes after c
    const ci = g.tabs.indexOf(c);
    g.bar.dispatch('dragover', { target: c.el, clientX: ci * 100 + 80, dataTransfer: dt });
    assert.strictEqual(g.tabsEl.children.indexOf(gapEl()), g.tabsEl.children.indexOf(c.el) + 1, 'gap after c');
    g.bar.dispatch('drop', { target: c.el, clientX: ci * 100 + 80, dataTransfer: dt });
    a.el.dispatch('dragend', { dataTransfer: Object.assign(dt, { dropEffect: 'move' }) });
    assert.strictEqual(g.tabs.length, n);
    assert.strictEqual(g.tabs[g.tabs.length - 1], a, 'a is last now');
    assert.ok(!gapEl(), 'gap gone');
    assert.ok(!a.el.classList.contains('drag-src') && !a.el.classList.contains('dragging'));
    assert.ok(ai < g.tabs.length - 1);
    // over the panes: no gap in the strip, the split box shows instead
    place();
    b.el.dispatch('dragstart', { dataTransfer: dt, clientX: 10, clientY: 5 });
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(gapEl());
    g.el.dispatch('dragover', { target: g.panesEl, clientX: 400, clientY: 300, dataTransfer: dt });
    assert.ok(!gapEl(), 'gap closed over the panes');
    b.el.dispatch('dragend', { dataTransfer: Object.assign(dt, { dropEffect: 'none' }), screenX: 0, screenY: 0 });
    assert.ok(!b.el.classList.contains('drag-src'), 'cancelled: the tab is back');
  },

  async 'tab dragged out: the new window opens under the mouse, smaller, inside the screen'() {
    const SW = global.SW, S = SW.S;
    await SW.openSession({ kind: 'shell', where: 'local', project: '' }); await settle();
    const opened = [];
    global.open = (url, name, feat) => { opened.push(feat); return {}; };
    const keep = global.screen;
    global.screen = { availWidth: 1920, availHeight: 1080, availLeft: 0, availTop: 0 };
    global.outerWidth = 1600; global.outerHeight = 1000;
    try {
      SW.moveToNewWindow(S.active, 500, 200, true);
      assert.match(opened[0], /width=1280,height=800,left=430,top=150/);
      await SW.openSession({ kind: 'shell', where: 'local', project: '' }); await settle();
      SW.moveToNewWindow(S.active, 1900, 1070, true);          // near the corner: kept on the screen
      assert.match(opened[1], /left=640,top=280/);
    } finally { global.screen = keep; delete global.outerWidth; delete global.outerHeight; }
  },

  async 'extra windows: move a tab out, get it back, never twice'() {
    const SW = global.SW, S = SW.S;
    await SW.openSession({ kind: 'shell', where: 'local', project: '' }); await settle();
    const tab = S.active, n = S.tabs.length;
    const opened = [];
    global.open = (url, name, feat) => { opened.push({ url, name, feat }); return {}; };
    const wid = SW.moveToNewWindow(tab);
    assert.ok(wid);
    assert.strictEqual(opened.length, 1);
    assert.match(opened[0].url, new RegExp('#t=testtoken&w=' + wid + '&take=' + tab.id + '$'));
    assert.match(opened[0].feat, /popup=yes,width=\d+,height=\d+,left=\d+,top=\d+/);
    assert.strictEqual(S.tabs.length, n - 1, 'gone from this window');
    assert.ok(!calls.some((c) => c.method === 'DELETE' && c.url === '/api/sessions/' + tab.id), 'not killed');
    // the menu offers the other window
    fakeTabs = { sessions: [], windows: [{ id: wid, n: 2 }], now: 0 };
    await SW.syncTabs();
    const t2 = S.tabs[0];
    t2.el.dispatch('contextmenu', { clientX: 1, clientY: 1 });
    const labels = q('button', document.body.querySelector('#menu-root')).map((b) => b.textContent.trim());
    assert.ok(labels.indexOf('Move to new window') >= 0 && labels.indexOf('Move to window 2') >= 0, labels.join('|'));
    document.body.querySelector('#menu-root').replaceChildren();
    // while the move settles, the tab is not taken back
    fakeTabs = { sessions: [{ id: tab.id, title: 'x', spec: { kind: 'shell', project: '', where: 'local' }, alive: true, win: '', moved: 1e12 }], windows: [], now: 0 };
    await SW.syncTabs();
    assert.ok(!S.tabs.some((t) => t.id === tab.id));
    // a tab of a closed window comes back (moved after this window started); twice → still one tab
    fakeTabs.sessions.push({ id: 'back1', title: 'back', spec: { kind: 'shell', project: '', where: 'local' }, alive: true, win: '', moved: 1e12 });
    await SW.syncTabs(); await SW.syncTabs(); await settle();
    assert.strictEqual(S.tabs.filter((t) => t.id === 'back1').length, 1);
    // tabs of other windows and old tabs are left alone
    fakeTabs.sessions.push({ id: 'old1', title: 'old', spec: { kind: 'shell', project: '', where: 'local' }, alive: true, win: '', moved: 0 });
    await SW.syncTabs();
    assert.ok(!S.tabs.some((t) => t.id === 'old1'));
    // moved away by another window → let go here (without killing it)
    fakeTabs.sessions[1].win = wid;
    await SW.syncTabs(); await settle();
    assert.ok(!S.tabs.some((t) => t.id === 'back1'));
    assert.ok(!calls.some((c) => c.method === 'DELETE' && c.url === '/api/sessions/back1'));
    // Move to window N
    await SW.openSession({ kind: 'shell', where: 'local', project: '' }); await settle();
    const t3 = S.active;
    await SW.moveToWindow(t3, wid); await settle();
    assert.strictEqual(winOf[t3.id], wid);
    assert.ok(!S.tabs.includes(t3));
    // closed on another device (installed app ↔ web): the tab goes, nothing is sent back
    fakeTabs = { sessions: [{ id: 'dev1', title: 'Tasks', spec: { kind: 'tasks', project: '', where: '' }, alive: true, win: '', moved: 1e12 }], windows: [], now: 0 };
    await SW.syncTabs(); await settle();
    assert.ok(S.tabs.some((t) => t.id === 'dev1'), 'a tab opened on another device shows up');
    fakeTabs = { sessions: [], windows: [], now: 0, gone: ['dev1'] };
    await SW.syncTabs(); await settle();
    assert.ok(!S.tabs.some((t) => t.id === 'dev1'));
    assert.ok(!calls.some((c) => c.method === 'DELETE' && c.url === '/api/sessions/dev1'));
    fakeTabs = { sessions: [], windows: [], now: 0 };
  },

  async 'branches: shown next to the project, switch, track a remote one (stash asked), create'() {
    const SW = global.SW;
    await refreshFromOutside();
    const labels = q('.pbranch').map((e) => e.textContent.trim());
    assert.deepStrictEqual(labels, ['⎇ main', '⎇ dev']);
    q('.pbranch')[1].click(); await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Branch — shop/);
    const rows = () => q('.brow', modal).map((b) => b.querySelector('.bname').textContent);
    assert.deepStrictEqual(rows(), ['✓ dev', 'main', 'origin/feature/pay']);      // origin/dev has a local branch already
    // a branch only on the remote, with clashing changes: asked, then stashed
    q('.brow', modal)[2].click(); await settle();
    const ask = q('.modal').pop();
    assert.match(ask.textContent, /git stash/);
    q('.btn.primary', ask).pop().click(); await settle();
    const sw = calls.filter((c) => c.url === '/api/git/shop/switch');
    assert.deepStrictEqual(sw.map((c) => [c.body.branch, !!c.body.track, !!c.body.stash, c.body.repo, c.body.where]),
      [['origin/feature/pay', true, false, '', 'server'], ['origin/feature/pay', true, true, '', 'server']]);
    assert.ok(q('.toast').some((t) => /shop: on feature\/pay/.test(t.textContent)));
    // create a new branch by typing its name
    SW.branchPicker(SW.project('shop'), '', 'server', () => {}); await settle();
    const m2 = q('.modal').pop();
    const f = m2.querySelector('input');
    f.value = 'fix/login';
    f.dispatch('input');
    const last = q('.brow', m2).pop();
    assert.match(last.textContent, /Create branch “fix\/login”/);
    last.click(); await settle();
    const made = calls.filter((c) => c.url === '/api/git/shop/switch').pop();
    assert.deepStrictEqual([made.body.branch, made.body.create], ['fix/login', true]);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Codex archive and watch are read-only until explicitly resumed'() {
    const SW = global.SW, n = S_tabsCount();
    codexSessions = [{ agent: 'codex', id: 'saved', proj: 'cheshmeh', title: 'Saved work', last: 'latest', mtime: 123, prompts: 2 }];
    codexSessions.push({ agent: 'codex-server', id: 'peer', proj: 'cheshmeh', title: 'Remote job', first: '@CLAUDE.md instructions', mtime: 124, prompts: 1 });
    peerChats = [{ device: 'other', sessionId: 'peer', name: '@CLAUDE.md instructions', owner: 'Web', project: 'cheshmeh', agent: 'codex-server', status: 'busy' }];
    SW.claudeSessionsDialog(SW.project('cheshmeh')); await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Saved work/);
    const row = q('.run-row', modal).find(x => x.textContent.includes('Remote job'));
    assert.deepStrictEqual(q('button', row).map(b => b.textContent), ['Watch']);
    assert.strictEqual(S_tabsCount(), n);
    q('.icon-btn', modal)[0].click();
    codexSessions = []; peerChats = [];
  },

  async 'Claude sessions: running ones show on the project; watch, stop, never a second Claude'() {
    const SW = global.SW;
    await SW.refreshRunning(true); await settle();
    const colored = global.SW.S.tabs.filter((t) => t.info.spec.project === 'cheshmeh');
    assert.ok(colored.length && colored.every((t) => t.pane.classList.contains('colored') && t.el.classList.contains('colored')), 'project colour on the tab and around its area');
    const badge = q('.gb.run')[0];
    assert.ok(badge, 'a running Claude shows on the project');
    assert.strictEqual(badge.textContent, '1');
    assert.ok(badge.classList.contains('busy'));
    assert.match(badge.getAttribute('title'), /VS Code · busy/);
    const codex = { id: 'codex-open', isChat: true, busy: true, info: { spec: { project: 'cheshmeh', agent: 'codex-server' }, title: 'Check cart' } };
    SW.S.tabs.push(codex);
    badge.click(); await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Sessions — cheshmeh/);
    const cx = q('.run-row', modal).find(x => x.textContent.includes('Check cart'));
    assert.match(cx.textContent, /Codex · server/);
    assert.deepStrictEqual(q('button', cx).map(b => b.textContent), ['Show', 'Close']);
    SW.S.tabs.pop();
    const row = q('.run-row', modal)[0];
    assert.match(row.textContent, /Fix the payment page/);
    assert.match(row.textContent, /VS Code · working/);
    assert.deepStrictEqual(q('button', row).map((b) => b.textContent), ['Watch', 'Continue here', 'Stop']);
    // earlier conversations still list the running one (a closed parent chat is found here), marked running
    assert.deepStrictEqual(q('.sess-main', modal).map((e) => e.querySelector('.st').textContent), ['runningFix the payment page', 'Old work']);
    // opening the running conversation any other way asks first
    const before = calls.filter((c) => c.url === '/api/sessions').length;
    await SW.openSession({ kind: 'chat', project: 'cheshmeh', resume: CONV_VS, title: 'Claude · Fix the payment page' }); await settle();
    assert.strictEqual(calls.filter((c) => c.url === '/api/sessions').length, before, 'no second Claude started');
    const ask = q('.modal').pop();
    assert.match(ask.textContent, /Already running in VS Code/);
    assert.deepStrictEqual(q('.btn', ask).map((b) => b.textContent), ['Cancel', 'Watch it', 'Stop it there, continue here']);
    // Watch it: a read-only tab
    q('button', ask).find((b) => b.textContent === 'Watch it').click(); await settle();
    const w = calls.filter((c) => c.url === '/api/sessions').pop();
    assert.deepStrictEqual([w.body.kind, w.body.resume, w.body.watch], ['chat', CONV_VS, true]);
    const tab = SW.S.active;
    tab.applyState({ alive: true, busy: true, watch: { running: true, status: 'busy', owner: 'vscode' } });
    assert.ok(tab.pane.classList.contains('watching'));
    assert.match(tab.watchBar.textContent, /Watching — runs in VS Code, working/);
    tab.ta.value = 'hello'; tab.submit();
    assert.ok(!global.sockets[global.sockets.length - 1].sent.some((m) => m.t === 'send'), 'nothing is sent while watching');
    // Stop it from the Claude sessions dialog
    document.body.querySelector('#modal-root').replaceChildren();
    SW.claudeSessionsDialog(SW.project('cheshmeh')); await settle();
    const m2 = q('.modal').pop();
    q('button', q('.run-row', m2)[0]).find((b) => b.textContent === 'Stop').click(); await settle();
    q('.btn.danger', q('.modal').pop()).pop().click(); await settle();
    const st = calls.filter((c) => c.url === '/api/claude-running/stop').pop();
    assert.deepStrictEqual(st.body, { project: 'cheshmeh', pid: 4242, sessionId: CONV_VS });
    assert.ok(!q('.gb.run').some(b => b.getAttribute('title').includes('VS Code · busy')), 'stopped session gone from the project');
    tab.applyState({ alive: true, busy: false, watch: { running: false, status: '', owner: '' } });
    assert.match(tab.watchBar.textContent, /not running any more/);
    // now it can be continued here without a question
    q('button', tab.watchBar).find((b) => b.textContent === 'Continue here').click(); await settle();
    const c2 = calls.filter((c) => c.url === '/api/sessions').pop();
    assert.deepStrictEqual([c2.body.resume, !!c2.body.watch], [CONV_VS, false]);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'server load: cpu, ram and disk above Claude usage; details with the busiest processes'() {
    await new Promise((r) => setTimeout(r, 5200)); await settle();          // polled every 5 s
    const el = document.body.querySelector('#server-stats');
    assert.ok(!el.classList.contains('hidden'));
    const ms = q('.um', el);
    assert.deepStrictEqual(ms.map((m) => [m.querySelector('.ul').textContent, m.querySelector('.up').textContent]), [['cpu', '92%'], ['ram', '78%'], ['disk', '24%']]);
    assert.ok(ms[0].classList.contains('err') && ms[1].classList.contains('warn') && !ms[2].classList.contains('warn'));
    assert.match(el.title, /Memory 12\.4 GB of 16\.0 GB/);
    el.click(); await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /8 cores/);
    assert.match(modal.textContent, /postgres/);
    assert.match(modal.textContent, /4\.8 GB/);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'all Claude sessions from the Menu; a Claude chat without a project from the sidebar'() {
    const SW = global.SW;
    fakeRunning = { cheshmeh: [{ pid: 7001, sessionId: CONV_VS, cwd: '/home/esi/cheshmeh', status: 'busy', owner: 'vscode', relay: '', tab: '', tmux: '', started: Date.now() / 1000 - 60, updated: Date.now() / 1000 }],
      '': [{ pid: 7002, sessionId: '22222222-aaaa-bbbb-cccc-000000000009', cwd: '/home/esi', status: 'idle', owner: 'terminal', relay: '', tab: '', tmux: '', started: Date.now() / 1000 - 600, updated: Date.now() / 1000 - 30 }] };
    await SW.refreshRunning(true); await settle();
    document.body.querySelector('#btn-settings').click();
    const item = q('button').find((b) => b.textContent.trim().indexOf('Sessions · Claude & Codex — all projects…') === 0);
    assert.ok(item, 'in the Menu');
    assert.match(item.textContent, /2 running/);
    item.click(); await settle();
    const modal = q('.modal').pop();
    assert.match(modal.textContent, /Sessions — all projects/);
    assert.deepStrictEqual(q('.run-proj', modal).map((e) => e.textContent), ['cheshmeh · 1', 'No project (home folder) · 1']);
    assert.strictEqual(q('.run-row', modal).length, 2);
    // earlier conversations of every project, newest first, with the project's name
    assert.ok(calls.some((c) => c.url === '/api/claude-sessions/cheshmeh') && calls.some((c) => c.url === '/api/claude-sessions/'));
    assert.match(q('.sess-main', modal)[1].textContent, /Old work.*cheshmeh/);
    // Stop in another project from here
    q('button', q('.run-row', modal)[1]).find((b) => b.textContent === 'Stop').click(); await settle();
    q('.btn.danger', q('.modal').pop()).pop().click(); await settle();
    const st = calls.filter((c) => c.url === '/api/claude-running/stop').pop();
    assert.deepStrictEqual([st.body.project, st.body.pid], ['', 7002]);
    document.body.querySelector('#modal-root').replaceChildren();
    // the sidebar's Claude button: a chat without a project
    const n = calls.length;
    document.body.querySelector('#btn-claude').click();
    q('button', q('.menu').pop()).find((b) => b.textContent.indexOf('Claude') === 0).click(); await settle();
    const post = calls.slice(n).find((c) => c.url === '/api/sessions');
    assert.deepStrictEqual([post.body.kind, post.body.project], ['chat', undefined]);
    fakeRunning = { cheshmeh: [] };
  },

  async 'Alt+W closes the active tab; empty section is removed when closed'() {
    const before = q('.tab').length;
    const tab = q('.tab')[0];
    tab.querySelector('.x').click();
    await settle();
    assert.strictEqual(q('.tab').length, before - 1);
  },
  async 'run commands: the address a command prints gets an Open link; the last result shows; shared rows are marked'() {
    const SW = global.SW, S = SW.S;
    const tab = await SW.openSession({ kind: 'run', project: 'cheshmeh', cmdId: 'c1' }); await settle();
    const ws = global.sockets[global.sockets.length - 1];
    ws.onmessage({ data: JSON.stringify({ t: 'o', d: '\x1b[32m** Angular Live Development Server is listening, open your browser on http://localhost:4200/ **\x1b[0m' }) });
    assert.strictEqual(tab.foundUrl, 'http://localhost:4200/');
    const bar = tab.pane.querySelector('.urlbar');
    assert.ok(bar && /localhost:4200/.test(bar.textContent));
    assert.strictEqual(bar.querySelector('a').getAttribute('href'), 'http://localhost:4200/');
    assert.ok(q('.res').some((e) => e.classList.contains('link')), 'an ↗ next to the running command');
    ws.onmessage({ data: JSON.stringify({ t: 'x', code: 1 }) });
    SW.renderProjects();
    const res = q('.res').find((e) => e.classList.contains('err'));
    assert.ok(res && res.textContent === '✗1', 'the last run failed with 1');
    SW.closeTab(tab, true); await settle();
  },
  async 'Changes tab: changed files, the diff, commit only the ticked ones, discard'() {
    const SW = global.SW, S = SW.S;
    const tab = await SW.openSession({ kind: 'changes', project: 'cheshmeh', focus: ['/home/esi/cheshmeh/cheshmeh-web-app/web/x.ts'] }); await settle();
    assert.ok(tab.isChanges);
    const rows = q('.ch-row', tab.pane);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('.ft-name').textContent), ['main.go', 'x.ts']);
    assert.strictEqual(tab.sel.path, 'web/x.ts', 'the file Claude changed is shown first');
    assert.ok(calls.some((c) => c.url.indexOf('/api/git/cheshmeh/diff?repo=cheshmeh-web-app&where=local&path=web%2Fx.ts') === 0));
    // the same tab is reused
    assert.strictEqual(await SW.openSession({ kind: 'changes', project: 'cheshmeh' }), tab);
    // leave x.ts out of the commit
    const box = rows[1].querySelector('input');
    box.checked = false; box.dispatch('click', { stopPropagation() {} });
    assert.strictEqual(tab.commitBtn.textContent, 'Commit 1 of 2');
    tab.msg.value = 'fix main';
    tab.commit(); await settle();
    const cm = calls.filter((c) => c.url === '/api/git/cheshmeh/commit').pop();
    assert.deepStrictEqual([cm.body.repo, cm.body.message, cm.body.files], ['cheshmeh-web-app', 'fix main', ['api/main.go']]);
    tab.discard([tab.files()[0]]); await settle();
    const dlg = q('.modal').pop();
    assert.match(dlg.textContent, /Throw away the changes to api\/main\.go/);
    q('button', dlg).find((b) => b.textContent === 'Discard').click(); await settle();
    const dc = calls.filter((c) => c.url === '/api/git/cheshmeh/discard').pop();
    assert.deepStrictEqual(dc.body.files, ['api/main.go']);
    SW.closeTab(tab, true); await settle();
  },

  async 'Tasks board: + dialog, columns, drag between columns, edit, filter, ask Claude'() {
    const SW = global.SW, S = SW.S;
    for (let i = 0; i < 10; i++) dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    const rc = new Element('b'); rc.className = 'rcount'; document.body.querySelector('#btn-tasks').append(rc);
    document.body.querySelector('#btn-tasks').click(); await settle();
    const tab = S.active;
    assert.ok(tab && tab.isTasks, 'the rail button opens the Tasks tab');
    assert.strictEqual(calls.filter((c) => c.url === '/api/sessions' && c.body.kind === 'tasks').pop().body.title, 'Tasks');
    document.body.querySelector('#btn-tasks').click(); await settle();
    assert.strictEqual(S.tabs.filter((t) => t.isTasks).length, 1, 'one Tasks tab, reused');
    // four columns, in this order
    assert.deepStrictEqual(q('.tk-cname', tab.board).map((e) => e.textContent), ['Backlog', 'To do', 'In progress', 'Done']);
    const cards = (st) => q('.tk-card', tab.cols[st].list);
    const texts = (st) => cards(st).map((c) => q('.tk-ctext', c)[0].textContent);
    assert.strictEqual(q('.tk-empty', tab.cols.todo.list).length, 1, 'an empty column says where tasks go');
    const modal = () => q('.modal').pop();
    // + New task: a dialog
    q('.tk-new', tab.pane)[0].click();
    let d = tab.dialog;
    assert.ok(d && modal(), 'the dialog opens');
    assert.strictEqual(d.status.value, 'todo');
    d.save();
    assert.match(q('.add-err', modal())[0].textContent, /Write the task first/);
    d.text.value = 'fix login'; d.project.value = 'cheshmeh'; d.prio.value = '1';
    d.text.dispatch('keydown', { key: 'Enter' });
    assert.strictEqual(tab.dialog, null, 'Enter adds and closes');
    assert.deepStrictEqual(texts('todo'), ['fix login'], 'shown at once');
    assert.ok(cards('todo')[0].classList.contains('pending'));
    await settle();
    // + of a column adds into that column
    q('.tk-cadd', tab.cols.backlog.el)[0].click();
    d = tab.dialog; assert.strictEqual(d.status.value, 'backlog');
    d.text.value = 'صفحه پرداخت'; d.project.value = 'shop'; d.save(); await settle();
    q('.tk-cadd', tab.cols.todo.el)[0].click();
    d = tab.dialog; d.text.value = 'call Sara'; d.save(); await settle();
    assert.deepStrictEqual(texts('backlog'), ['صفحه پرداخت']);
    assert.deepStrictEqual(texts('todo'), ['fix login', 'call Sara']);
    const c0 = cards('todo')[0];
    assert.strictEqual(q('.tk-pill', c0)[0].textContent, 'High');
    assert.strictEqual(q('.tk-cproj', c0)[0].textContent, 'cheshmeh');
    assert.strictEqual(q('.tk-ctext', cards('backlog')[0])[0].getAttribute('dir'), 'auto', 'Persian reads right');
    assert.strictEqual(tab.countEl.textContent, '3 open');
    assert.strictEqual(rc.textContent, '3');
    // drag a card into another column: onto a card (before / after it) or onto the empty column
    const hit = (el) => { global.document.elementFromPoint = () => el; };
    tab.dragStart(tab.find(fakeTasks.tasks[2].id), cards('todo')[1], 10, 10);
    assert.ok(cards('todo')[1].classList.contains('dragging'));
    assert.strictEqual(q('.tk-ghost').length, 1, 'a copy follows the pointer');
    hit(q('.tk-empty', tab.cols.doing.list)[0]); tab.dragMove(100, 100);
    assert.ok(tab.cols.doing.el.classList.contains('drop'));
    tab.dragEnd(); await settle();
    assert.strictEqual(q('.tk-ghost').length, 0);
    assert.deepStrictEqual(texts('doing'), ['call Sara']);
    assert.strictEqual(fakeTasks.tasks.find((t) => t.text === 'call Sara').status, 'doing');
    tab.dragStart(tab.find(fakeTasks.tasks[0].id), cards('todo')[0], 10, 10);
    hit(q('.tk-ctext', cards('doing')[0])[0]); tab.dragMove(100, 100);         // lower half of the card: after it
    assert.ok(cards('doing')[0].classList.contains('drop-before'));
    tab.dragMove(100, 590);
    assert.ok(cards('doing')[0].classList.contains('drop-after'));
    tab.dragEnd(); await settle();
    assert.deepStrictEqual(texts('doing'), ['call Sara', 'fix login']);
    assert.deepStrictEqual(texts('todo'), []);
    // drop on itself: nothing sent
    const n0 = calls.length;
    tab.dragStart(tab.find(fakeTasks.tasks[0].id), cards('doing')[1], 10, 10);
    hit(cards('doing')[1]); tab.dragMove(100, 100); tab.dragEnd(); await settle();
    assert.strictEqual(calls.filter((c, i) => i >= n0 && c.method === 'POST' && c.url === '/api/tasks').length, 0);
    // to Done from the ⋯ menu (also the touch way)
    const menuBtn = (label) => q('button', document.body.querySelector('#menu-root')).find((b) => b.textContent.indexOf(label) === 0);
    q('.tk-cmore', cards('doing')[0])[0].click();
    assert.ok(!menuBtn('In progress'), 'its own column is not offered');
    menuBtn('Done').click(); await settle();
    assert.deepStrictEqual(texts('done'), ['call Sara']);
    assert.strictEqual(fakeTasks.tasks.find((t) => t.text === 'call Sara').done, true);
    assert.strictEqual(rc.textContent, '2');
    // Move up inside a column
    q('.tk-cadd', tab.cols.doing.el)[0].click(); d = tab.dialog; d.text.value = 'deploy'; d.save(); await settle();
    assert.deepStrictEqual(texts('doing'), ['fix login', 'deploy']);
    q('.tk-cmore', cards('doing')[1])[0].click();
    assert.ok(menuBtn('Move down').disabled);
    menuBtn('Move up').click(); await settle();
    assert.deepStrictEqual(texts('doing'), ['deploy', 'fix login']);
    // click a card: edit in the same dialog (text, status, project) — not right after a drag
    cards('doing')[1].click();
    assert.strictEqual(tab.dialog, null, 'the click that ends a drag does not open it');
    tab.justDragged = 0;
    cards('doing')[1].click();
    d = tab.dialog;
    assert.strictEqual(d.text.value, 'fix login');
    assert.strictEqual(d.status.value, 'doing');
    d.text.value = 'fix login page'; d.status.value = 'backlog'; d.save(); await settle();
    assert.deepStrictEqual(texts('backlog'), ['fix login page', 'صفحه پرداخت'], 'on top of the new column');
    // filter one project: the + dialog takes that project
    tab.filterSel.value = 'shop'; tab.filterSel.dispatch('change');
    assert.deepStrictEqual(texts('backlog'), ['صفحه پرداخت']);
    assert.strictEqual(q('.tk-cproj', tab.board).length, 0, 'no project label when one project is shown');
    q('.tk-new', tab.pane)[0].click();
    assert.strictEqual(tab.dialog.project.value, 'shop');
    tab.dialog.close();
    tab.setFilter('');
    // clear done
    q('.tk-hbtn', tab.cols.done.el)[0].click(); await settle();
    q('.btn', document.body.querySelector('#modal-root')).find((b) => b.textContent === 'Remove').click(); await settle();
    assert.deepStrictEqual(texts('done'), []);
    assert.ok(!fakeTasks.tasks.some((t) => t.text === 'call Sara'));
    // ask Claude from the dialog: a new chat in the task's project with the task in its box
    cards('backlog')[1].click();
    q('.btn', modal()).find((b) => b.textContent === 'Ask Claude').click(); await settle();
    const chat = S.active;
    assert.ok(chat.isChat);
    assert.strictEqual(chat.info.spec.project, 'shop');
    assert.strictEqual(chat.ta.value, 'صفحه پرداخت');
    SW.closeTab(chat, true); await settle();
    // another device changed the board: seen on the next look
    fakeTasks.tasks.push({ id: 'b00000000001', text: 'from the phone', project: '', prio: 2, status: 'doing', done: false });
    fakeTasks.rev++;
    SW.activate(tab); tab.ensureOpen(); await settle();
    assert.ok(texts('doing').indexOf('from the phone') >= 0);
    // delete from the dialog
    cards('doing').find((c) => c.textContent.indexOf('from the phone') === 0).click();
    q('.btn', modal()).find((b) => b.textContent === 'Delete').click(); await settle();
    assert.ok(!fakeTasks.tasks.some((t) => t.text === 'from the phone'));
    delete global.document.elementFromPoint;
    SW.closeTab(tab, true); await settle();
    assert.ok(!S.tabs.some((t) => t.isTasks));
  },

  async 'Computers: connect this computer, builds per project, rules; a question pops up in the window'() {
    const S = global.SW.S;
    freshMarks();
    global.SWComputers.open('cheshmeh'); await settle();
    const md = q('.modal').pop();
    assert.match(md.textContent, /This computer/);
    assert.match(md.textContent, /laptop/);
    assert.match(md.textContent, /npm test/, 'remembered commands are listed');
    byText('button', 'Connect this computer').click(); await settle();
    assert.deepStrictEqual(fakePc.posts.pop(), { on: true });
    assert.strictEqual(S.pc.on, true);
    const row = q('.pc-build', md).find((r) => r.classList.contains('focus'));
    assert.ok(row, 'opened at the project of the menu');
    assert.match(row.textContent, /Commands run on the server/);
    q('button', row).find((b) => b.textContent === 'My computers').click(); await settle();
    assert.strictEqual(fakePc.devs.builds.cheshmeh, 'computers');
    const row2 = q('.pc-build', md).find((r) => r.classList.contains('focus'));
    assert.match(row2.textContent, /Commands run on laptop/, 'says where it runs now');
    // with two computers, one can be chosen for the project
    fakePc.devs.devices.push({ id: 'b2b2b2b2b2b2', name: 'desk', os: 'windows', since: 1, online: false });
    global.SWComputers._setInfo(JSON.parse(JSON.stringify(fakePc.devs)));
    q('button', md).find((b) => b.textContent === 'Refresh').click(); await settle();
    const pinRow = q('.pc-build', md).find((r) => r.classList.contains('focus'));
    const pin = q('select', pinRow)[0];
    assert.ok(pin, 'choose the computer');
    pin.value = 'b2b2b2b2b2b2'; pin.dispatch('change'); await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/pc/builds').pop().body, { project: 'cheshmeh', on: 'computers', dev: 'b2b2b2b2b2b2' });
    fakePc.devs.pins = { cheshmeh: 'b2b2b2b2b2b2' };
    global.SWComputers._setInfo(JSON.parse(JSON.stringify(fakePc.devs)));
    assert.match(global.SWComputers.buildState('cheshmeh').text, /desk \(chosen for this project\) is not connected/);
    assert.match(global.SWComputers.buildState('cheshmeh', null, 'a1b2c3d4e5f6').text, /Commands run on laptop \(chosen for this chat/, 'the chat beats the project');
    delete fakePc.devs.pins; fakePc.devs['default'] = 'b2b2b2b2b2b2';
    global.SWComputers._setInfo(JSON.parse(JSON.stringify(fakePc.devs)));
    assert.match(global.SWComputers.buildState('cheshmeh').text, /desk \(your default computer\)/);
    const def = q('select', md).find((x) => x.classList.contains('pc-default'));
    assert.ok(def, 'a default computer for all projects');
    def.value = 'b2b2b2b2b2b2'; def.dispatch('change'); await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/pc/default').pop().body, { dev: 'b2b2b2b2b2b2' });
    delete fakePc.devs['default'];
    fakePc.devs.devices.pop(); delete fakePc.devs.pins;
    global.SWComputers._setInfo(JSON.parse(JSON.stringify(fakePc.devs)));
    // the sidebar marks it: works (a computer is connected) / will stop (none)
    await settle();
    const head = () => q('.proj-head').find((x) => /cheshmeh/.test(x.textContent));
    assert.strictEqual(q('.pcb', head())[0].textContent, '⚒ laptop', 'builds here, on which computer: not the same mark as Local only');
    assert.ok(q('.pcb', head())[0].classList.contains('ok'));
    assert.strictEqual(global.SWComputers.menuLabel('cheshmeh'), 'My computers');
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { devices: [Object.assign({}, fakePc.devs.devices[0], { online: false })] }));
    assert.ok(q('.pcb', head())[0].classList.contains('bad'), 'red when no computer is connected');
    assert.match(q('.pcb', head())[0].getAttribute('title'), /cannot run its commands/);
    assert.strictEqual(global.SWComputers.menuLabel('cheshmeh'), 'My computers · none on');
    assert.ok(!q('.proj-head').some((x) => /shop/.test(x.textContent) && q('.pcb', x).length), 'server projects: no mark');
    const ta = q('textarea', md);
    ta[0].value = 'npm run *\n\n ng build* ';
    const modeBtns = q('.segb', md);
    assert.deepStrictEqual(modeBtns.map((b) => b.querySelector('b').textContent), ['same as chat', 'ask', 'ask new', 'auto'], 'like Claude\'s modes');
    modeBtns[1].click();
    assert.ok(modeBtns[1].classList.contains('on') && !modeBtns[0].classList.contains('on'));
    q('button', md).find((b) => b.textContent === 'Save rules').click(); await settle();
    const saved = fakePc.posts.pop();
    assert.deepStrictEqual(saved.allow, ['npm run *', 'ng build*']);
    assert.strictEqual(saved.mode, 'every');
    q('.icon-btn', md)[0].click(); await settle();
    // Claude asks to run a command here: in the working chat of that project, above its message box
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const chat = S.active; chat.busy = true;
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const other = S.active; other.busy = true;        // another working chat of the same project, the one in view
    fakePc.asks = { asks: [{ id: 'q1', project: 'cheshmeh', cmd: 'npx tsc --noEmit', until: Date.now() / 1000 + 100, run: 'r0', chat: '0123456789abcdef', session: chat.info.id }], runs: [], now: Date.now() / 1000, output: 'panel' };
    await global.SWComputers.poll(); await settle();
    assert.ok(!q('.modal').some((m) => /Run on this computer/.test(m.textContent)), 'no dialog over other tabs');
    assert.strictEqual(q('.pc-perm', other.msgs).length, 0, 'not in another chat, even of the same project');
    assert.ok(chat.el.classList.contains('bell'), 'its tab rings');
    SW.closeTab(other, true); await settle();
    const card = q('.pc-perm', chat.msgs)[0];
    assert.ok(card, 'the question is a card in the chat');
    assert.strictEqual(chat.msgs.lastChild, card, 'at the end: right above the message box');
    assert.match(q('.pc-cmd', card)[0].textContent, /npx tsc --noEmit/);
    assert.match(card.textContent, /not run if nobody answers in \d+s/);
    q('button', card).find((b) => b.textContent === 'Always allow this').click(); await settle();
    assert.deepStrictEqual(fakePc.answers.pop(), { id: 'q1', answer: 'always' });
    assert.ok(card.classList.contains('done'));
    assert.match(card.textContent, /Always allowed here/);
    assert.ok(!q('button', card).length, 'buttons gone once answered');
    // answered elsewhere / time ran out: the card says what happened
    fakePc.asks = { asks: [{ id: 'q2', project: 'cheshmeh', cmd: 'npm test', until: Date.now() / 1000 + 100, run: 'r2' }], runs: [], now: Date.now() / 1000, output: 'chat' };
    await global.SWComputers.poll(); await settle();
    const card2 = q('.pc-perm', chat.msgs).pop();
    fakePc.asks = { asks: [], runs: [{ id: 'r2', state: 'denied', project: 'cheshmeh', cmd: 'npm test', start: 1 }], now: Date.now() / 1000, output: 'chat' };
    await global.SWComputers.poll(); await settle();
    assert.match(card2.textContent, /Not run on this computer/);
    // "same as chat" and the chat is in auto: runs without a question
    chat.mode = 'auto';
    fakePc.asks = { asks: [{ id: 'q4', project: 'cheshmeh', cmd: 'npm run lint', until: Date.now() / 1000 + 100, run: 'r4' }], runs: [], now: Date.now() / 1000, output: 'chat', mode: 'chat' };
    const nCards = q('.pc-perm', chat.msgs).length;
    await global.SWComputers.poll(); await settle();
    assert.deepStrictEqual(fakePc.answers.pop(), { id: 'q4', answer: 'once' });
    assert.strictEqual(q('.pc-perm', chat.msgs).length, nCards, 'no question card');
    assert.match(chat.msgs.textContent, /without asking \(chat in auto\): npm run lint/);
    fakePc.asks = { asks: [], runs: [], now: Date.now() / 1000, output: 'chat', mode: 'chat' };
    await global.SWComputers.poll(); await settle();
    chat.mode = 'default';
    SW.closeTab(chat, true); await settle();
    // that chat is in another window of this app: nothing here
    fakePc.asks = { asks: [{ id: 'q5', project: 'cheshmeh', cmd: 'x', until: Date.now() / 1000 + 100, chat: 'aaaaaaaaaaaaaaaa', session: 'elsewhere' }], runs: [], now: Date.now() / 1000, output: 'chat' };
    const toastTexts = () => Array.from(new Set(q('.toast').map((t) => t.textContent.replace(/^×\d+/, ''))));
    const nToasts = toastTexts().length;
    await global.SWComputers.poll(); await settle();
    assert.ok(!q('.modal').some((m) => /Run on this computer/.test(m.textContent)));
    assert.strictEqual(toastTexts().length, nToasts, 'not even a toast');
    // that chat is not open in this app (started on the web): one quiet toast; clicking it asks
    fakePc.asks = { asks: [{ id: 'q3', project: 'zzz', cmd: 'npm run build', until: Date.now() / 1000 + 100, chat: 'bbbbbbbbbbbbbbbb', session: '' }], runs: [], now: Date.now() / 1000, output: 'panel' };
    await global.SWComputers.poll(); await settle();
    await global.SWComputers.poll(); await settle();
    assert.ok(!q('.modal').some((m) => /Run on this computer/.test(m.textContent)), 'no dialog by itself');
    const t = q('.toast').filter((x) => /npm run build/.test(x.textContent));
    assert.strictEqual(t.length, 1, 'said once');
    t[0].click(); await settle();
    const ask = q('.modal').pop();
    assert.match(ask.textContent, /Run on this computer\?/);
    q('button', ask).find((b) => b.textContent === 'Allow once').click(); await settle();
    assert.deepStrictEqual(fakePc.answers.pop(), { id: 'q3', answer: 'once' });
    assert.ok(!q('.modal').some((m) => /Run on this computer/.test(m.textContent)), 'closed');
    // the mode of this computer is right in the card; auto runs the waiting command at once
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const chat3 = S.active; chat3.busy = true;
    fakePc.asks = { asks: [{ id: 'q6', project: 'cheshmeh', cmd: 'docker ps', until: Date.now() / 1000 + 100, chat: 'cccccccccccccccc', session: chat3.info.id }], runs: [], now: Date.now() / 1000, output: 'chat', mode: 'new' };
    await global.SWComputers.poll(); await settle();
    const card6 = q('.pc-perm', chat3.msgs).pop();
    const msel = q('select', card6)[0];
    assert.strictEqual(msel.value, 'new', 'the current mode is shown');
    msel.value = 'all'; msel.dispatch('change'); await settle();
    assert.deepStrictEqual(fakePc.posts.pop(), { mode: 'all' });
    assert.deepStrictEqual(fakePc.answers.pop(), { id: 'q6', answer: 'once' }, 'auto: runs now');
    assert.ok(card6.classList.contains('done'));
    fakePc.asks = { asks: [], runs: [], now: Date.now() / 1000, output: 'chat' };
    await global.SWComputers.poll(); await settle();
    SW.closeTab(chat3, true); await settle();
    // output "panel": a running command opens the live box
    fakePc.asks = { asks: [], runs: [{ id: 'r1', state: 'running', project: 'cheshmeh', cmd: 'npm run build', start: 1 }], now: Date.now() / 1000, output: 'panel' };
    await global.SWComputers.poll(); await settle();
    const box = q('.pc-live')[0];
    assert.ok(box, 'live output box');
    assert.match(box.textContent, /building…/);
    q('.icon-btn', box)[0].click();
    S.pc = { on: false };
  },

  async 'Local only project: added from Add project; its mark; run commands run on this computer'() {
    const S = global.SW.S;
    S.pc = { on: true };
    document.body.querySelector('#modal-root').replaceChildren();
    q('.add-link').find((b) => b.textContent === '+ add project').click(); await settle();
    const modal = q('.modal').pop();
    q('.segb', modal).find((b) => /Local only/.test(b.textContent)).click(); await settle();
    assert.match(modal.textContent, /Nothing goes to the server/);
    assert.ok(!/Connect this computer first/.test(modal.textContent));
    const inp = q('input', modal).find((i) => i.getAttribute('placeholder') === '~/projects/my-project');
    inp.value = '~/work/mine';
    q('.btn.primary', modal).pop().click(); await settle();
    assert.deepStrictEqual(fakePc.local, { name: '', local: '~/work/mine' });
    // where it lives: green while its computer is connected, red when not
    const pr = S.projects.find((x) => x.name === 'cheshmeh');
    pr.localOnly = 'a1b2c3d4e5f6';
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { builds: { cheshmeh: 'local', shop: 'server' } }));
    const head = () => q('.proj-head').find((x) => /cheshmeh/.test(x.textContent));
    assert.ok(q('.pcb', head())[0].classList.contains('ok'));
    assert.strictEqual(q('.pcb', head())[0].textContent, '⌂ laptop');
    assert.match(q('.pcb', head())[0].getAttribute('title'), /Lives on laptop/);
    assert.strictEqual(global.SWComputers.menuLabel('cheshmeh'), 'Local only');
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { devices: [], builds: { cheshmeh: 'local', shop: 'server' } }));
    assert.ok(q('.pcb', head())[0].classList.contains('bad'));
    assert.strictEqual(q('.pcb', head())[0].textContent, '⌂ local off');
    assert.strictEqual(global.SWComputers.menuLabel('cheshmeh'), 'Local only · off');
    // its chat says where the work runs, and a command's live output is inside its own Bash card
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { self: 'a1b2c3d4e5f6', builds: { cheshmeh: 'local', shop: 'server' } }));
    S.pc = { on: true };
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const chat = S.active;
    global.SWComputers.decorate();
    assert.strictEqual(chat.whereEl.textContent, '⌂ laptop ▾', 'top right of the chat: which computer');
    assert.strictEqual(chat.whereEl.parentNode, chat.topRight, 'at the top of the chat, not in the status line');
    assert.strictEqual(chat.topRight.parentNode, chat.body);
    assert.strictEqual(chat.topRight.lastChild, chat.whereEl, 'beside the line badge, not on top of it');
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { self: 'a1b2c3d4e5f6', builds: { cheshmeh: 'server', shop: 'server' } }));
    assert.strictEqual(chat.whereEl.textContent, '▣ server');
    chat.whereEl.onclick({ currentTarget: chat.whereEl });
    assert.ok(q('.menu').some((m) => /Run on my computers/.test(m.textContent)), 'click: change where it runs');
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { self: 'a1b2c3d4e5f6', builds: { cheshmeh: 'computers', shop: 'server' } }));
    assert.strictEqual(chat.whereEl.textContent, '⚒ laptop ▾');
    chat.whereEl.onclick({ currentTarget: chat.whereEl });
    const it = q('.menu').pop();
    assert.match(it.textContent, /Project setting \(laptop\)/, 'the chat can pick its computer');
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { self: 'a1b2c3d4e5f6', builds: { cheshmeh: 'local', shop: 'server' } }));
    assert.match(chat.whereEl.getAttribute('title') || chat.whereEl.title, /Lives on laptop/);
    chat.onEvent({ type: 'assistant', message: { id: 'm9', content: [{ type: 'tool_use', id: 'tb1', name: 'Bash', input: { command: 'npm run build' } }] } });
    assert.strictEqual(q('.where-tag', chat.cards.tb1)[0].textContent, 'PC', 'a tiny tag: ran on the computer');
    fakePc.asks = { asks: [], runs: [{ id: 'r1', state: 'running', project: 'cheshmeh', cmd: 'npm run build', start: Date.now() / 1000, session: chat.info.id }], now: Date.now() / 1000, output: 'panel' };
    await global.SWComputers.poll(); await settle();
    const live = q('.pc-run-live', chat.cards.tb1)[0];
    assert.ok(live, 'the output is in the Bash card of that chat');
    assert.match(live.textContent, /running on laptop/);
    assert.match(live.textContent, /building…/);
    assert.strictEqual(q('.pc-live').length, 0, 'no floating box over other tabs');
    chat.onEvent({ type: 'assistant', message: { id: 'm10', content: [{ type: 'tool_use', id: 'tb2', name: 'Bash', input: { command: 'ls ~/.claude/projects/x/memory/' } }] } });
    assert.strictEqual(q('.where-tag', chat.cards.tb2)[0].textContent, 'server', "Claude's own files: on the server");
    chat.onEvent({ type: 'assistant', message: { id: 'm11', content: [{ type: 'tool_use', id: 'tr1', name: 'Read', input: { file_path: '/x' } }] } });
    assert.strictEqual(q('.where-tag', chat.cards.tr1).length, 0, 'only Bash cards');
    // its dev servers on the computer: above the message box, with ↗ and ■
    const now = Date.now() / 1000;
    fakePc.asks = { asks: [], runs: [], now, output: 'chat', link: 'connected',
      bg: [{ name: 'web', project: 'cheshmeh', cmd: 'ng serve', url: 'http://localhost:8050', state: 'running', start: 1 },
        { name: 'other', project: 'shop', cmd: 'x', url: '', state: 'running', start: 1 }] };
    await global.SWComputers.poll(); await settle();
    const chips = q('.pc-dev-chip', chat.devsEl);
    assert.strictEqual(chips.length, 1, 'only this project\'s');
    assert.match(chips[0].textContent, /web:8050/);
    assert.strictEqual(q('a', chips[0])[0].getAttribute('href'), 'http://localhost:8050');
    // …and in the sidebar under its project: every port, live output, ■ stop
    fakePc.asks.bg[0].urls = ['http://localhost:8050', 'http://localhost:9090/api'];
    await global.SWComputers.poll(); await settle();
    const proj = q('.proj').find((e) => e.dataset.proj === 'cheshmeh');
    const line = q('.dev-line', proj);
    assert.strictEqual(line.length, 1, "only this project's");
    assert.deepStrictEqual(q('.dev-port', line[0]).map((a) => a.textContent), [':8050', ':9090']);
    assert.strictEqual(q('.dev-port', line[0])[1].getAttribute('href'), 'http://localhost:9090/api');
    assert.strictEqual(q('.dev-line', q('.proj').find((e) => e.dataset.proj === 'shop')).length, 1);
    line[0].click(); await settle();
    const logMd = q('.modal').find((m) => /▶ web · cheshmeh/.test(m.textContent));
    assert.ok(logMd, 'live output');
    assert.match(logMd.textContent, /ng serve/);
    logMd.onclose && logMd.onclose();
    document.body.querySelector('#modal-root').replaceChildren();
    q('.dev-stop', line[0])[0].click(); await settle();
    assert.strictEqual(fakePc.stopped, 'web');
    fakePc.stopped = null;
    q('button', q('.pc-dev-chip', chat.devsEl)[0])[0].click(); await settle();
    assert.strictEqual(fakePc.stopped, 'web');
    // a new dev server got its address: offered once (or opened by itself with the setting)
    fakePc.asks = Object.assign({}, fakePc.asks, { bg: [{ name: 'api', project: 'cheshmeh', cmd: 'go run .', url: 'http://localhost:5010', state: 'running', start: 7 }] });
    await global.SWComputers.poll(); await settle();
    await global.SWComputers.poll(); await settle();
    assert.strictEqual(q('.toast').filter((t) => /api is running at http:\/\/localhost:5010/.test(t.textContent)).length, 1, 'once');
    const opened = [];
    const oldOpen = global.window.open;
    global.window.open = (u) => opened.push(u);
    fakePc.asks = Object.assign({}, fakePc.asks, { autoOpen: true, bg: [{ name: 'web2', project: 'cheshmeh', cmd: 'ng serve', url: 'http://localhost:4300', state: 'running', start: 8 }] });
    await global.SWComputers.poll(); await settle();
    assert.deepStrictEqual(opened, ['http://localhost:4300']);
    global.window.open = oldOpen;
    fakePc.asks = Object.assign({}, fakePc.asks, { autoOpen: false });
    // the computer's link drops while Claude works: said at once in the chat; back → Continue
    chat.busy = true;
    fakePc.asks = Object.assign({}, fakePc.asks, { bg: [], link: 'error' });
    await global.SWComputers.poll(); await settle();
    assert.match(chat.msgs.textContent, /lost its connection to the server/);
    fakePc.asks = Object.assign({}, fakePc.asks, { link: 'connected' });
    await global.SWComputers.poll(); await settle();
    assert.match(chat.msgs.textContent, /connected again/);
    assert.ok(q('button', chat.msgs).some((b) => b.textContent === 'Continue'));
    chat.busy = false;
    fakePc.asks = { asks: [], runs: [], now: Date.now() / 1000, output: 'chat' };
    SW.closeTab(chat, true); await settle();
    // the link's quality next to "simab": 5 bars + what goes over it now
    fakePc.net = { state: 'connected', rtt: 95, bars: 4, down: 2048, up: 3 * 1048576 };
    await global.SWComputers.pollNet(); await settle();
    const net = document.body.querySelector('#pc-net');
    assert.ok(!net.classList.contains('hidden'));
    assert.strictEqual(q('.nb', net).filter((b) => b.classList.contains('on')).length, 4);
    assert.match(net.textContent, /↓2\.0 KB\/s ↑3\.0 MB\/s/);
    assert.match(net.title || net.getAttribute('title'), /95 ms/);
    S.pc = { on: false };
    delete pr.localOnly;
    await global.SWComputers.pollNet();
    assert.ok(net.classList.contains('hidden'), 'only with Local only projects on a connected computer');
    // a project built on the computers: its run commands run here, even one saved as "server"
    pr.buildsOn = 'computers';
    pr.commands = [{ id: 'c9', name: 'api', cmd: 'go run .', where: 'server', cwd: '', url: '' }];
    SW.renderProjects();
    const cmd = q('.cmd').find((x) => /api/.test(x.textContent));
    assert.match(cmd.textContent, /loc/);
    assert.match(cmd.getAttribute('title'), /runs on this computer/);
    pr.buildsOn = 'server';
    SW.renderProjects();
    assert.match(q('.cmd').find((x) => /api/.test(x.textContent)).textContent, /srv/);
    pr.commands = [{ id: 'c1', name: 'web', cmd: 'npm start', where: 'local', cwd: 'web', url: '' }];
    delete pr.buildsOn;
    S.pc = { on: false };
    SW.renderProjects();
  },

  async 'web: a chat\'s command on my computer shows live in its Bash card, old finished ones do not'() {
    const S = global.SW.S;
    const views = [];
    const tab = { pcRunView: (r, out, who) => views.push([r.id, r.state, out, who]), busy: true, closed: false,
      info: { spec: { project: 'lo', relay: 'aaaaaaaaaaaaaaaa' } } };
    const oldTabs = S.tabs, oldProjects = S.projects;
    S.web = true;
    S.tabs = [tab];
    S.projects = [{ name: 'lo', remote: '~/.simab-mnt/lo', localOnly: 'a1b2c3d4e5f6', buildsOn: 'local' }];
    try {
      global.fakeWebRuns = { runs: [{ id: 'old', state: 'done', code: 0, out: 'x', dev: 'ESIPC' },
        { id: 'r1', state: 'running', out: 'building…', dev: 'ESIPC' }] };
      global.SWComputers._webRuns(); await settle();
      global.fakeWebRuns = { runs: [{ id: 'r1', state: 'done', code: 0, out: 'building… done', dev: 'ESIPC' }] };
      global.SWComputers._webRuns(); await settle();
      global.SWComputers._webRuns(); await settle();
      assert.deepStrictEqual(views, [['r1', 'running', 'building…', 'ESIPC'], ['r1', 'done', 'building… done', 'ESIPC']]);
    } finally { S.tabs = oldTabs; S.projects = oldProjects; delete global.fakeWebRuns; S.web = false; }
  },

  async 'web: Connect a computer gives one line with a one-time link'() {
    const S = global.SW.S;
    S.web = true;
    global.location = global.location || {};
    global.location.origin = 'https://ws.example';
    document.body.querySelector('#modal-root').replaceChildren();
    global.SWComputers.open(); await settle();
    const md = q('.modal').pop();
    q('button', md).find((b) => /Connect a computer/.test(b.textContent)).click(); await settle();
    const dlg = q('.modal').pop();
    const line = q('.pc-cmd', dlg)[0].textContent;
    assert.match(line, /SIMAB_PAIR='https:\/\/ws\.example\/pair\/C0de_x+'/);
    assert.match(line, /install\.(sh|ps1)/);
    const tabs = q('.pc-seg button', dlg).length ? q('.pc-seg button', dlg) : q('button', q('.pc-seg', dlg)[0]);
    tabs.find((b) => /Windows/.test(b.textContent)).click();
    assert.match(q('.pc-cmd', dlg)[0].textContent, /^\$env:SIMAB_PAIR='https:\/\/ws\.example\/pair\/C0de_x+'; irm .*install\.ps1 \| iex$/);
    tabs.find((b) => /Mac/.test(b.textContent)).click();
    assert.match(q('.pc-cmd', dlg)[0].textContent, /^curl -fsSL .*install\.sh \| SIMAB_PAIR='.*' bash$/);
    document.body.querySelector('#modal-root').replaceChildren();
    // a question of one of the user's computers shows in the web chat that asks, and is answered from here
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const chat = S.active;
    fakePc.remote = { asks: [{ id: 'abcdefabcdef', dev: 'a1b2c3d4e5f6', devName: 'laptop', project: 'cheshmeh', cmd: 'npm test',
      until: Date.now() / 1000 + 90, chat: 'dddddddddddddddd', session: chat.info.id }], online: 1, now: Date.now() / 1000 };
    await global.SWComputers.webPoll(); await settle();
    const card = q('.pc-perm', chat.msgs).pop();
    assert.ok(card, 'in the web chat');
    assert.match(card.textContent, /on laptop/);
    assert.strictEqual(q('select', card).length, 0, 'the mode is set on the computer itself');
    q('button', card).find((b) => b.textContent === 'Allow once').click(); await settle();
    // allowing from the web needs that computer's own MFA code first
    const code = q('.modal').pop();
    assert.match(code.textContent, /Code of “laptop”/);
    assert.ok(!fakePc.remoteAnswers || !fakePc.remoteAnswers.length, 'nothing sent before the code');
    q('input', code)[0].value = '123456';
    q('button', code).find((b) => b.textContent === 'Save').click(); await settle();
    assert.strictEqual(fakePc.unlocked.code, '123456');
    assert.strictEqual(fakePc.unlocked.dev, 'a1b2c3d4e5f6');
    assert.deepStrictEqual(fakePc.remoteAnswers.pop(), { dev: 'a1b2c3d4e5f6', id: 'abcdefabcdef', answer: 'once' });
    SW.closeTab(chat, true); await settle();
    // a run command of the computer: off while it is not connected, ▶ starts it there from the phone
    const cmdRow = () => q('.cmd').find((x) => /web/.test(x.querySelector('.nm').textContent));
    fakePc.remote = { asks: [], online: 0, now: Date.now() / 1000, bg: [] };
    await global.SWComputers.webPoll(); await settle();
    assert.ok(cmdRow().classList.contains('off'));
    assert.match(cmdRow().textContent, /⚒ your computer · off/);
    fakePc.remote = { asks: [], online: 1, now: Date.now() / 1000, bg: [], unlocked: { a1b2c3d4e5f6: Date.now() / 1000 + 3600 } };
    await global.SWComputers.webPoll(); await settle();
    assert.ok(!cmdRow().classList.contains('off'));
    cmdRow().click(); await settle();
    assert.deepStrictEqual(fakePc.remoteRun, { project: 'cheshmeh', id: 'c1', dev: '' });
    const out = q('.modal').pop();
    assert.match(out.textContent, /compiled ok/);
    assert.match(out.textContent, /localhost:4300 \(on that computer\)/);
    q('button', out).find((b) => /Stop/.test(b.textContent)).click(); await settle();
    assert.deepStrictEqual(fakePc.remoteStopped, { dev: 'a1b2c3d4e5f6', name: 'run-c1' });
    // running → the row shows ■ and opens the output instead of starting it again
    fakePc.remote = { asks: [], online: 1, now: Date.now() / 1000, bg: [{ name: 'run-c1', project: 'cheshmeh', state: 'running', dev: 'a1b2c3d4e5f6', devName: 'laptop' }] };
    await global.SWComputers.webPoll(); await settle();
    assert.match(cmdRow().textContent, /■/);
    fakePc.remoteRun = null;
    cmdRow().click(); await settle();
    assert.strictEqual(fakePc.remoteRun, null, 'not started twice');
    document.body.querySelector('#modal-root').replaceChildren();
    fakePc.remote = null;
    S.web = false;
  },

  async 'web: "Ask me" on a shared link is answered on the phone (S.web known only after boot)'() {
    const src = fs.readFileSync(path.join(ROOT, 'gui/static/computers.js'), 'utf8');
    assert.ok(!/if \(S\.web\) \{\s*setInterval/.test(src), 'the poll is not skipped when computers.js loads before boot');
    const S = global.SW.S;
    S.web = true;
    fakePc.guestAsks = [{ id: 'abcdef123456', t: 'cheshmeh/front', label: 'Chrome on Android', ip: '5.6.7.8', until: Date.now() / 1000 + 300 }];
    await global.SWComputers.guestPoll(); await settle();
    const md = q('.modal').pop();
    assert.match(md.textContent, /Someone wants to open your link/);
    q('button', md).find((b) => b.textContent === 'Allow 1 hour').click(); await settle();
    assert.deepStrictEqual(fakePc.guestAnswer, { id: 'abcdef123456', answer: 'hour' });
    await global.SWComputers.guestPoll(); await settle();
    document.body.querySelector('#modal-root').replaceChildren();
    S.web = false;
  },

  async 'Saved prompts: "/" in a chat lists them (this project + all), the text goes in; dialog saves'() {
    await global.SWPrompts.load();
    await SW.openSession({ kind: 'chat', project: 'cheshmeh' }); await settle();
    const tab = global.SW.S.active;
    tab.ta.value = '/'; tab.ta.selectionStart = tab.ta.selectionEnd = 1;
    tab.slashPopup();
    const rows = q('.sl', tab.slashEl).map((e) => e.textContent);
    assert.ok(rows[0].indexOf('/tests') >= 0, 'saved prompts first');
    assert.ok(!rows.some((r) => /deploy/.test(r)), 'not the one of another project');
    assert.ok(rows.some((r) => /saved prompts…/.test(r)), 'manage entry');
    tab.ta.value = '/te'; tab.ta.selectionStart = tab.ta.selectionEnd = 3;
    tab.slashPopup();
    tab.pickSlash(0);
    assert.strictEqual(tab.ta.value, 'Write tests and run them.');
    SW.closeTab(tab, true); await settle();
    document.body.querySelector('#modal-root').replaceChildren();
    global.SWPrompts.dialog(); await settle();
    const md = q('.modal').pop();
    assert.strictEqual(q('.pr-row', md).length, 2);
    q('button', md).find((b) => b.textContent === '+ New prompt').click(); await settle();
    const rowsEl = q('.pr-row', md);
    const last = rowsEl[rowsEl.length - 1];
    const name = q('input', last)[0]; name.value = 'lint'; name.dispatch('input');
    const text = q('textarea', last)[0]; text.value = 'Run the linter.'; text.dispatch('input');
    q('button', md).find((b) => b.textContent === 'Save').click(); await settle();
    assert.strictEqual(fakePc.promptsSaved.rev, 3);
    assert.deepStrictEqual(fakePc.promptsSaved.prompts.map((p) => p.name), ['tests', 'deploy', 'lint']);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Tab pins and model filters preserve existing history'() {
    const tab = SW.S.active;
    const action = label => SW.layoutItemsFor(tab).find(item => item && item.label === label).action();
    action('Pin tab');
    assert.ok(tab.el.classList.contains('pinned'));
    action('Unpin tab');
    assert.ok(!tab.el.classList.contains('pinned'));
    SW.historyDialog(); await settle();
    const modal = q('.modal').pop();
    const model = q('.hist-model', modal)[0];
    model.value = 'test-model'; model.dispatch('change');
    assert.strictEqual(q('.hrow', modal).length, 1);
    const group = q('.hist-group', modal)[0];
    group.value = 'Model'; group.dispatch('change');
    assert.strictEqual(q('.hday', modal)[0].textContent, 'test-model');
    q('.icon-btn', modal)[0].click();
  },

  async 'History: search inside every chat, open the conversation'() {
    document.body.querySelector('#modal-root').replaceChildren();
    document.body.querySelector('#btn-history').click(); await settle();
    const md = q('.modal').pop();
    const inp = q('input', md)[0];
    inp.value = 'refund';
    q('button', md).find((b) => b.textContent === 'Search in chats').click(); await settle();
    assert.match(fakePc.searched, /chat-search\?q=refund/);
    const hits = q('.hs-hit', md);
    assert.strictEqual(hits.length, 2);
    assert.strictEqual(q('mark', hits[0])[0].textContent, 'Refund');
    assert.ok(hits[1].classList.contains('off'), 'not one of the projects');
    const n = global.SW.S.tabs.length;
    hits[0].click(); await settle();
    assert.strictEqual(global.SW.S.tabs.length, n + 1);
    assert.strictEqual(global.SW.S.active.info.spec.resume, CONV_OLD, 'continues that conversation');
    SW.closeTab(global.SW.S.active, true); await settle();
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Health: everything at a glance, a row opens its details'() {
    document.body.querySelector('#modal-root').replaceChildren();
    SW.healthDialog(); await settle();
    const md = q('.modal').pop();
    const rows = q('.hl-row', md);
    const byTitle = (t) => rows.find((r) => r.querySelector('b').textContent === t);
    assert.ok(byTitle('Server').classList.contains('err'), 'CPU 92%');
    assert.match(byTitle('Server').textContent, /CPU 92% · memory 78% · disk 24%/);
    assert.ok(byTitle('Containers'), 'containers row');
    assert.match(byTitle('Claude').textContent, /running/);
    byTitle('Server').click(); await settle();
    assert.ok(q('.modal').pop() !== md, 'server details opened');
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Speed test: real down / up / round trip'() {
    document.body.querySelector('#modal-root').replaceChildren();
    global.SWComputers.speedTest(); await settle();
    const md = q('.modal').pop();
    q('button', md).find((b) => b.textContent === 'Start').click(); await settle();
    assert.deepStrictEqual(q('.speed-tile b', md).length ? q('.speed-tile b', md).map((b) => b.textContent) : q('b', q('.speed-tiles', md)[0]).map((b) => b.textContent), ['87.5', '21.3', '34']);
    assert.match(md.textContent, /Good enough/);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Setup check: what is missing, with a fix button each'() {
    document.body.querySelector('#modal-root').replaceChildren();
    await global.SWComputers.setupCheck(); await settle();
    const md = q('.modal').pop();
    const rows = q('.setup-row', md);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('.setup-ic').textContent), ['✓', '✗', '○']);
    assert.strictEqual(q('button', rows[0]).length, 0, 'nothing to fix');
    q('button', rows[2])[0].click(); await settle();
    assert.ok(fakePc.sshfsFetched);
    const n = S_tabsCount();
    q('button', q('.setup-row', q('.modal').pop())[1])[0].click(); await settle();
    assert.strictEqual(S_tabsCount(), n + 1, 'Sign in opens Claude in a server terminal');
    assert.strictEqual(global.SW.S.active.info.spec.kind, 'claude');
    SW.closeTab(global.SW.S.active, true); await settle();
    document.body.querySelector('#modal-root').replaceChildren();
  },

  'phone: the tools are a left column of the open drawer, like the laptop / tablet (not a bottom row)'() {
    const css = fs.readFileSync(path.join(ROOT, 'gui/static/app.css'), 'utf8');
    assert.match(css, /body\.compact\.side-open \.rail \{ display: flex; position: fixed; z-index: 46; left: 0; top: 0; bottom: 0; width: 54px;/);
    assert.match(css, /body\.compact\.side-open #sidebar \{ left: 54px;/);
    assert.ok(!/body\.compact\.side-open \.rail \{[^}]*flex-direction: row/.test(css), 'no bottom row any more');
  },

  'phone: the project list uses the whole width, the name has its own line, rows are big enough for a finger'() {
    const css = fs.readFileSync(path.join(ROOT, 'gui/static/app.css'), 'utf8');
    const rule = function (sel) {
      const i = css.lastIndexOf('\n' + sel + ' {');
      assert.ok(i >= 0, sel);
      return css.slice(i, css.indexOf('}', i));
    };
    assert.match(css, /body\.compact\.side-open #sidebar \{ left: 54px; width: min\(400px, calc\(100vw - 54px\)\); \}/);
    assert.match(rule('body.compact .proj-head'), /flex-wrap: wrap;.*min-height: 44px/);
    assert.match(rule('body.compact .proj-head .proj-name'), /order: 1; flex: 1 0 calc\(100% - 64px\)/, 'marks never squeeze the name');
    assert.match(rule('body.compact .proj-head > .icon-btn'), /order: 2;/, '⋯ stays beside the name');
    assert.match(rule('body.compact .proj-head > :is(.gb, .gbs)'), /order: 3;/, 'marks go under the name');
    assert.match(rule('body.compact .proj .acts'), /flex-wrap: wrap/);
    assert.match(rule('body.compact .proj-body .cmd'), /min-height: 38px/);
    assert.ok(!/display:/.test(rule('body.compact .proj-body .cmd')), 'folded commands stay hidden');
  },

  async 'sidebar marks: "…" until the first fresh answer; this computer counts as on while its link is up'() {
    const S = global.SW.S;
    global.SWComputers._fresh(false);
    const pr = S.projects.find((x) => x.name === 'cheshmeh');
    global.SWComputers._setInfo(Object.assign({}, fakePc.devs, { self: 'a1b2c3d4e5f6', builds: { cheshmeh: 'computers', shop: 'server' },
      devices: [Object.assign({}, fakePc.devs.devices[0], { online: false })] }));
    const head = () => q('.proj-head').find((x) => /cheshmeh/.test(x.textContent));
    assert.strictEqual(q('.pcb', head())[0].textContent, '⚒ PC …', 'checking, not an old off');
    // the fresh answer still says offline, but this computer's own link is up → on
    S.pc = { on: true };
    fakePc.asks = { asks: [], runs: [], now: Date.now() / 1000, output: 'chat', link: 'connecting', bg: [] };
    await global.SWComputers.poll(); await settle();
    fakePc.asks = { asks: [], runs: [], now: Date.now() / 1000, output: 'chat', link: 'connected', bg: [] };
    fakePc.devs = Object.assign({}, fakePc.devs, { self: 'a1b2c3d4e5f6', builds: { cheshmeh: 'computers', shop: 'server' },
      devices: [Object.assign({}, fakePc.devs.devices[0], { online: false })] });
    await global.SWComputers.poll(); await settle();
    assert.strictEqual(fakePc.devUrl, '/api/pc/devices/fresh', 'link came up: asked again at once');
    assert.strictEqual(q('.pcb', head())[0].textContent, '⚒ laptop');
    fakePc.devs = Object.assign({}, fakePc.devs, { devices: [Object.assign({}, fakePc.devs.devices[0], { online: true })] });
    delete fakePc.devs.builds;
    fakePc.devs.builds = { cheshmeh: 'server', shop: 'server' };
    global.SWComputers._setInfo(JSON.parse(JSON.stringify(fakePc.devs)));
    S.pc = { on: false };
  },

  async 'Computers: in tabs like Settings, the chosen tab is remembered, a project opens on Commands run on'() {
    global.SW.S.web = false;
    document.body.querySelector('#modal-root').replaceChildren();
    let dlg = global.SWComputers.open(); await settle();
    let md = q('.modal').pop();
    const tabs = q('.set-tab', md).map((b) => b.textContent);
    assert.deepStrictEqual(tabs, ['This computer', 'Your computers', 'Commands run on', 'Permission', 'Phone access', 'Recent commands']);
    assert.strictEqual(q('.pc-card', md).length, 0);
    q('.set-tab', md)[3].click();
    const vis = q('.set-group', md).filter((g) => !g.classList.contains('hidden'));
    assert.strictEqual(vis.length, 1);
    assert.match(vis[0].textContent, /Projects that may run here/);
    dlg.close();
    dlg = global.SWComputers.open(); await settle();
    md = q('.modal').pop();
    assert.strictEqual(q('.set-tab.active', md)[0].textContent, 'Permission');
    dlg.close();
    dlg = global.SWComputers.open('cheshmeh'); await settle();
    md = q('.modal').pop();
    assert.strictEqual(q('.set-tab.active', md)[0].textContent, 'Commands run on');
    localStorage.setItem('sw-pc-tab', '');
    dlg.close();
  },
  async 'Computers: Phone access shows who is in from the phone, with Disconnect and the log'() {
    global.SW.S.web = false;
    const now = Date.now() / 1000;
    fakePc.access = { mfa: true, now: now, runs: [],
      devices: [{ id: 'cccccccccccc', name: 'Phone', at: now - 900, last: now - 60 }, { id: 'dddddddddddd', name: 'Tablet', at: now - 800, last: 0 }],
      unlocks: [{ id: 'aaaaaaaaaaaa', by: 'Chrome on Android', dev: 'cccccccccccc', at: now - 60, until: now + 3500 }],
      terms: [{ id: 'bbbbbbbbbbbb', unlock: 'aaaaaaaaaaaa', project: 'cheshmeh', at: now - 30, by: 'Chrome on Android' }],
      log: [{ t: now - 30, kind: 'term', text: 'terminal opened in cheshmeh', by: 'Chrome on Android' }] };
    document.body.querySelector('#modal-root').replaceChildren();
    global.SWComputers.open(); await settle();
    const md = q('.modal').pop();
    const sec = q('.set-group', md).find((x) => /Phone access/.test(x.textContent));
    assert.ok(sec, 'its own tab on this computer');
    assert.match(sec.textContent, /Chrome on Android/);
    assert.match(sec.textContent, /terminal in cheshmeh/);
    assert.match(sec.textContent, /Remote activity \(1\)/);
    assert.match(sec.textContent, /Phone.*connected now/);
    assert.match(sec.textContent, /Tablet.*not used yet/);
    assert.ok(q('button', sec).some((b) => b.textContent === 'Add a device…'), 'more devices: phone, tablet…');
    q('button', sec).find((b) => b.textContent === 'Disconnect').click(); await settle();
    assert.strictEqual(fakePc.disconnected, 'aaaaaaaaaaaa');
    assert.match(sec.textContent, /Nobody is connected/);
    const ok = global.SW.confirmDlg; global.SW.confirmDlg = () => Promise.resolve(true);
    q('button', sec).find((b) => b.textContent === 'Turn off').click(); await settle();
    global.SW.confirmDlg = ok;
    assert.deepStrictEqual(fakePc.mfa, { op: 'off' }, 'no code asked on this computer');
    assert.match(sec.textContent, /Off —/);
    fakePc.access = null;
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Computers: "checking…" until the fresh answer, never an old offline / connected first'() {
    fakePc.devs = Object.assign({}, fakePc.devs, { devices: [Object.assign({}, fakePc.devs.devices[0], { online: true })] });
    global.SWComputers._setInfo(JSON.parse(JSON.stringify(fakePc.devs)));     // what the sidebar knew
    document.body.querySelector('#modal-root').replaceChildren();
    global.SWComputers.open();
    const md = q('.modal').pop();
    const row = () => q('.pc-dev', md)[0];
    assert.match(row().textContent, /checking…/);
    assert.ok(!/connected|offline/.test(row().querySelector('small').textContent));
    await settle();
    assert.strictEqual(fakePc.devUrl, '/api/pc/devices/fresh', 'asked now, not the 10 s old list');
    assert.match(row().textContent, /connected · last connected/);
    document.body.querySelector('#modal-root').replaceChildren();
  },

  async 'Ctrl+P: go to a file of the project you are in'() {
    const SW = global.SW, S = SW.S;
    for (let i = 0; i < 10; i++) dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });   // earlier tests' dialogs
    const files = await SW.openSession({ kind: 'files', project: 'cheshmeh' }); await settle();
    global.dispatchEvent({ type: 'keydown', key: 'p', code: 'KeyP', ctrlKey: true, preventDefault() {}, stopPropagation() {} });
    await settle();
    const pal = q('.palette').pop();
    assert.ok(pal, 'the file finder opens');
    const inp = pal.querySelector('input');
    inp.value = 'main';
    inp.dispatch('input');
    const res = q('.res', pal);
    assert.strictEqual(res[0].querySelector('.qo-name').textContent, 'main.go');
    assert.ok(!res.some((r) => /\/$/.test(r.textContent)), 'no folders');
    res[0].click(); await settle();
    assert.strictEqual(S.active, files);
    assert.strictEqual(files.file.path, 'cheshmeh-web-app/api/main.go');
    SW.closeTab(files, true); await settle();
  }
  ,
  async 'file search ranks like VS Code, marks the letters, takes :line, stays fast'() {
    const SW = global.SW;
    const mk = (l) => l.map((f) => ({ f, low: f.toLowerCase(), base: f.lastIndexOf('/') + 1 }));
    const items = mk(['docs/main/readme.txt', 'src/domain.go', 'src/main.go', 'src/main_test.go', 'web/UserProfileCard.tsx', 'web/upper_case.ts', 'api/user/service.go', 'api/order/service.go']);
    const find = (s, recent, memo) => SW.findFiles(items, s, 10, recent, memo).map((x) => x.f);
    assert.deepStrictEqual(find('main').slice(0, 4), ['src/main.go', 'src/main_test.go', 'src/domain.go', 'docs/main/readme.txt']);
    assert.strictEqual(find('upc')[0], 'web/UserProfileCard.tsx', 'the capitals of a name');
    assert.strictEqual(find('user service')[0], 'api/user/service.go');
    assert.strictEqual(find('service user')[0], 'api/user/service.go', 'words in any order');
    assert.strictEqual(find('order\\serv')[0], 'api/order/service.go', 'a Windows path');
    assert.strictEqual(find('service.go', ['api/user/service.go'])[0], 'api/user/service.go', 'opened before: first');
    assert.deepStrictEqual(find('zzz'), []);
    assert.deepStrictEqual(SW.parseFileQuery('src/Main.go:12:3'), { words: ['src/main.go'], line: 12 });
    const hit = SW.findFiles(items, 'upc', 1)[0];
    assert.strictEqual(Object.keys(hit.pos).map((i) => hit.f[i]).join(''), 'UPC');
    const memo = {};
    for (const s of ['s', 'se', 'ser', 'serv u', 'm', 'ma']) assert.deepStrictEqual(find(s, [], memo), find(s), 'typing on finds the same: ' + s);
    const many = mk(Array.from({ length: 30000 }, (_, i) => 'packages/module' + (i % 300) + '/src/components/Item' + i + 'View.tsx'));
    const t = Date.now();
    assert.strictEqual(SW.findFiles(many, 'item29999', 100)[0].f, 'packages/module299/src/components/Item29999View.tsx');
    SW.findFiles(many, 'itvw', 100);
    assert.ok(Date.now() - t < 3000, 'took ' + (Date.now() - t) + ' ms');
    console.log('     30,000 files, two searches: ' + (Date.now() - t) + ' ms');
  },

  async 'Ctrl+P: a line, the last files, Ctrl+P again, a lost dialog; an open file can be closed'() {
    const SW = global.SW, S = SW.S;
    const press = (o) => global.dispatchEvent(Object.assign({ type: 'keydown', key: 'p', code: 'KeyP', ctrlKey: true, preventDefault() {}, stopPropagation() {} }, o));
    const files = await SW.openSession({ kind: 'files', project: 'cheshmeh' }); await settle();
    press({ key: 'ح' }); await settle();                     // Persian keyboard
    let pal = q('.palette').pop(), inp = pal.querySelector('input');
    inp.value = 'mgo:2'; inp.dispatch('input');
    assert.ok(q('.hit', pal).length, 'the matched letters are marked');
    q('.res', pal)[0].click(); await settle();
    assert.strictEqual(files.file.path, 'cheshmeh-web-app/api/main.go');
    assert.strictEqual(files.editor.selectionStart, 'line one\n'.length, 'at line 2');
    assert.strictEqual(SW.recentFiles('cheshmeh')[0], 'cheshmeh-web-app/api/main.go');
    // close: unsaved changes are asked about first
    const keep = window.confirm;
    const x = () => q('.files-x', files.pane)[0];
    files.file.dirty = true;
    window.confirm = () => false;
    x().click();
    assert.ok(files.file, 'kept');
    window.confirm = () => true;
    x().click();
    window.confirm = keep;
    assert.strictEqual(files.file, null);
    assert.match(files.vbody.textContent, /Pick a file/);
    assert.ok(!x(), 'no head without a file');
    // nothing typed: the last opened file first; Ctrl+P again goes to the next one
    press(); await settle();
    pal = q('.palette').pop();
    assert.match(q('.res', pal)[0].textContent, /main\.go/);
    press();
    assert.ok(q('.res', pal)[1].classList.contains('sel'));
    assert.strictEqual(q('.palette').length, 1);
    // taken off the screen without being closed: Ctrl+P still works
    document.body.querySelector('#modal-root').replaceChildren();
    press(); await settle();
    assert.strictEqual(q('.palette').length, 1);
    global.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
    // a terminal keeps Ctrl+P only while it is typed in
    const was = S.active;
    S.active = { term: {} };
    const ev = { ctrlKey: true, code: 'KeyP', key: 'p' }, ae = Object.getOwnPropertyDescriptor(document, 'activeElement');
    Object.defineProperty(document, 'activeElement', { configurable: true, writable: true, value: { classList: { contains: (c) => c === 'xterm-helper-textarea' } } });
    const typing = SW.isGlobalShortcut(ev);
    document.activeElement = document.body;
    const beside = SW.isGlobalShortcut(ev);
    if (ae) Object.defineProperty(document, 'activeElement', ae); else delete document.activeElement;
    S.active = was;
    assert.deepStrictEqual([typing, beside], [false, true]);
    SW.closeTab(files, true); await settle();
  },

  async 'run commands: "+ run command" on hover, many fold behind "N more"'() {
    await settle();
    const SW = global.SW, S = SW.S;
    const pr = S.projects.find((x) => x.name === 'cheshmeh'), keep = pr.commands;
    const projEl = () => q('.proj').find((e) => e.dataset.proj === 'cheshmeh');
    const add = () => q('.add-cmd', projEl())[0];
    const bodyOf = () => q('.proj-body', projEl())[0];
    SW.renderProjects();
    assert.ok(add().classList.contains('hov'), 'with commands: shown only on hover');
    pr.commands = Array.from({ length: 9 }, (_, i) => ({ id: 'k' + i, name: 'job' + i, cmd: 'echo ' + i, where: 'server', cwd: '', url: '' }));
    S.cmdsOpen.delete('cheshmeh');
    SW.renderProjects();
    const body = bodyOf();
    const extra = q('.cmd.extra', body);
    assert.strictEqual(extra.length, 4);
    assert.strictEqual(extra[0].querySelector('.nm').textContent, 'job5');
    const more = q('.cmd-more', body)[0];
    assert.strictEqual(more.textContent, '▾ 4 more');
    assert.ok(!body.classList.contains('all-cmds'));
    more.dispatch('click');
    assert.ok(body.classList.contains('all-cmds'));
    assert.strictEqual(more.textContent, '▴ less');
    assert.deepStrictEqual(JSON.parse(localStorage.getItem('sw-cmds-open')), ['cheshmeh']);
    SW.renderProjects();
    assert.ok(bodyOf().classList.contains('all-cmds'), 'stays open after a re-render');
    S.cmdsOpen.delete('cheshmeh');
    pr.commands = pr.commands.slice(0, 6);           // one over the limit: no fold for a single row
    SW.renderProjects();
    assert.strictEqual(q('.cmd.extra', bodyOf()).length, 0);
    pr.commands = [];
    SW.renderProjects();
    assert.ok(!add().classList.contains('hov'), 'no commands: always shown');
    pr.commands = keep; SW.renderProjects();
  },

  async terminalCopyPasteWithoutShift() {
    await SW.openSession({ kind: 'shell', where: 'local', project: '' }); await settle();
    const tab = SW.S.active, term = tab.term;
    const copied = [];
    global.navigator.clipboard = { writeText: (t) => { copied.push(t); return Promise.resolve(); }, readText: () => Promise.resolve('') };
    const key = (code, o) => Object.assign({ type: 'keydown', code, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, preventDefault() {} }, o);
    let sel = '';
    term.hasSelection = () => !!sel; term.getSelection = () => sel; term.clearSelection = () => { sel = ''; };
    assert.strictEqual(tab.keyFilter(key('KeyC')), true, 'Ctrl+C with nothing selected stays ^C');
    sel = 'hello';
    assert.strictEqual(tab.keyFilter(key('KeyC')), false, 'Ctrl+C with a selection copies');
    assert.deepStrictEqual(copied, ['hello']);
    assert.strictEqual(sel, '', 'selection cleared, the next Ctrl+C is ^C again');
    sel = 'two';
    assert.strictEqual(tab.keyFilter(key('KeyC', { shiftKey: true })), false, 'Ctrl+Shift+C still copies');
    assert.deepStrictEqual(copied, ['hello', 'two']);
    assert.strictEqual(tab.keyFilter(key('KeyV')), false, 'Ctrl+V: the browser pastes');
    assert.strictEqual(tab.keyFilter(key('KeyV', { shiftKey: true })), false);
    assert.strictEqual(tab.keyFilter(key('KeyC', { altKey: true })), true, 'Ctrl+Alt+C goes to the terminal');
  },
  async 'a script whose download broke is fetched again before the app starts'() {
    const keep = global.SWFiles, body = document.body, add = body.appendChild, asked = [];
    global.SWFiles = undefined;
    body.appendChild = function (el) {
      if (el.tagName && /script/i.test(el.tagName)) {
        asked.push(el.src);
        if (asked.length === 2) global.SWFiles = keep;            // the second try gets through
        setTimeout(() => el.onload && el.onload(), 0);
        return el;
      }
      return add.call(this, el);
    };
    try {
      assert.deepStrictEqual(await global.SW._missingParts(3), []);
      assert.strictEqual(asked.length, 2);
      assert.ok(/^files\.js\?r=\d+$/.test(asked[0]), asked[0]);
      global.SWFiles = undefined;
      assert.deepStrictEqual(await global.SW._missingParts(1), ['files.js']);    // gives up: said by name
    } finally { body.appendChild = add; global.SWFiles = keep; }
  },

  async 'Codex default: choose either machine or Claude'() {
    const settings = global.SW.S.settings;
    const prev = settings.chatProvider;
    settings.chatProvider = 'codex';
    try {
      byText('.act', 'Chat').click();
      const buttons = q('button', q('.menu').pop());
      const names = buttons.map((b) => b.textContent).join('|');
      assert.match(names, /Codex.*this computer/);
      assert.match(names, /Codex.*server/);
      assert.match(names, /Claude.*server/);
      assert(q('.chat-picker').pop().querySelector('.ai-claude'));
      assert(q('.chat-picker').pop().querySelector('.ai-codex'));
      buttons.find((b) => /^Claude/.test(b.textContent)).click(); await settle();
      assert.strictEqual(calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST').pop().body.provider, 'claude');
      global.SW.closeTab(global.SW.S.tabs.at(-1)); await settle();
      byText('.act', 'Chat').click();
      q('button', q('.menu').pop()).find((b) => /^Codex.*server/.test(b.textContent)).click(); await settle();
      const post = calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST').pop();
      assert.strictEqual(post.body.agent, 'codex-server');
      const codexTab = global.SW.S.tabs.at(-1);
      assert.ok(codexTab.el.querySelector('.ai-codex'));
      global.SWComputers.decorate();
      assert.match(codexTab.whereEl.textContent, /server/);
      assert.strictEqual(global.SWComputers.bashWhere(codexTab, 'pwd'), 'server');
      global.SW.closeTab(global.SW.S.tabs.at(-1)); await settle();
    } finally { settings.chatProvider = prev; }
  },

  async 'other AI: Settings → AI connects opencode, then the project menu opens a chat with it'() {
    document.body.querySelector('#modal-root').replaceChildren();
    await global.SWAgents.load();
    q('.act.more')[0].click();
    const none = q('button').find((b) => b.textContent.indexOf('Other AI (opencode, …)…') === 0);
    assert.ok(none, 'nothing connected yet: a way to Settings → AI');
    none.click(); await settle();
    const modal = q('.modal').pop();
    assert.strictEqual(q('.set-tab.active', modal)[0].textContent, 'AI');
    const rows = q('.ag-item', modal);
    assert.deepStrictEqual(rows.map((r) => r.querySelector('b').textContent), ['opencode', 'Gemini CLI']);
    assert.match(rows[1].textContent, /not installed/);
    q('button', rows[0]).find((b) => b.textContent === 'Connect').click(); await settle();
    assert.deepStrictEqual(calls.filter((c) => c.url === '/api/agents' && c.method === 'POST').pop().body, { op: 'connect', id: 'opencode' });
    assert.match(q('.ag-item', modal)[0].textContent, /connected/);
    localStorage.setItem('sw-set-tab', '');
    document.body.querySelector('#modal-root').replaceChildren();
    byText('.act', 'Chat').click();            // the Chat button: Claude or another AI
    const names = q('button', q('.menu').pop()).map((b) => b.textContent);
    assert.ok(names[0].indexOf('Claude') === 0 && /server/.test(names[0]), names.join('|'));
    q('button', q('.menu').pop()).find((b) => b.textContent.indexOf('opencode') === 0).click(); await settle();
    const post = calls.filter((c) => c.url === '/api/sessions' && c.method === 'POST').pop();
    assert.strictEqual(post.body.agent, 'opencode');
    assert.strictEqual(post.body.agentName, 'opencode');
    assert.strictEqual(post.body.project, 'cheshmeh');
    const tab = global.SW.S.tabs[global.SW.S.tabs.length - 1];
    assert.strictEqual(tab.who, 'opencode');
    assert.ok(tab.effortSel.classList.contains('hidden'), 'no Claude effort for another AI');
    global.SW.closeTab(tab); await settle();
    global.fakeAgents.forEach((a) => { a.on = false; });
  },
  async 'Settings → Codex is admin-only and starts server device login'() {
    for (const admin of [false, true]) {
      global.sharedLogin = { admin };
      document.body.querySelector('#modal-root').replaceChildren();
      document.body.querySelector('#btn-settings').click();
      q('button').find(b => b.textContent.trim() === 'Settings…').click();
      for (let i = 0; i < 6; i++) await settle();
      const m = q('.modal').pop(), tabs = q('.set-tab', m);
      const idx = tabs.findIndex(b => b.textContent === 'Codex');
      if (!admin) {
        assert.strictEqual(idx, -1);
        assert.strictEqual(q('.codex-admin', m).length, 0);
        assert.strictEqual(q('.codex-version', m).length, 0);
        continue;
      }
      assert.strictEqual(idx, tabs.findIndex(b => b.textContent === 'Claude') + 1);
      tabs[idx].click();
      await settle();
      const version = q('.codex-version', m)[0];
      assert.match(version.textContent, /v0.169.0/);
      q('button', version).find(b => b.textContent === 'Check for updates').click();
      await settle();
      q('button', version).find(b => b.textContent === 'Update to v0.177.4').click();
      assert.ok(!calls.some(c => c.url === '/api/codex-version' && c.body.action === 'update'));
      q('button').find(b => b.textContent === 'Update Codex').click();
      await settle();
      assert.match(version.textContent, /v0.177.4.*Updated/);
      const box = q('.codex-admin', m)[0];
      q('button', box).find(b => b.textContent === 'Sign in with ChatGPT').click();
      await settle();
      assert.match(box.textContent, /ABCD-12345/);
      assert.ok(calls.some(c => c.url === '/api/codex-shared-login' && c.body && c.body.action === 'start'));
    }
    delete global.sharedLogin;
    localStorage.setItem('sw-set-tab', '');
  },

  async 'Local folder chat connects through Computers only on explicit server selection'() {
    const p = global.SW.project('cheshmeh'), before = { ...p }, pc = global.SW.S.pc;
    const start = calls.length;
    try {
      global.SW.S.pc = { on: true };
      Object.assign(p, { remote: '', local: '/work/cheshmeh', deviceOnly: true, localExists: true });
      for (let i = 0; i < 2; i++) {
        q('.newtab')[0].click();
        q('button', q('.menu').pop()).find(b => b.textContent === 'New chat').click();
        assert.strictEqual(q('button', q('.menu').pop()).filter(b => /^(Claude|Codex).*server/.test(b.textContent)).length, 2);
      }
      byText('.act', 'Chat').click();
      const items = q('button', q('.menu').pop()).filter(b => /^(Claude|Codex).*server/.test(b.textContent));
      assert.strictEqual(items.length, 2);
      assert.ok(items.every(b => !b.disabled));
      items.find(b => /^Codex/.test(b.textContent)).click();
      assert.ok(!calls.slice(start).some(c => c.url === '/api/pc/local'));
      q('button').find(b => b.textContent === 'Connect folder').click();
      for (let i = 0; i < 6; i++) await settle();
      const posts = calls.slice(start).filter(c => c.method === 'POST');
      assert.deepStrictEqual(posts.find(c => c.url === '/api/pc/local').body,
        { name: 'cheshmeh', local: '/work/cheshmeh', connectExisting: true });
      assert.ok(posts.some(c => c.url === '/api/sessions' && c.body.agent === 'codex-server'));
      assert.ok(!posts.some(c => c.url.startsWith('/api/sync')));
    } finally {
      global.SW.S.pc = pc;
      delete p.deviceOnly;
      Object.assign(p, before);
    }
  },

};

(async () => {
  let failed = 0;
  await settle();
  assert.ok(domReady, 'app.js waits for DOMContentLoaded');
  assert.ok(!calls.some((c) => /state/.test(c.url)), 'app.js asked /api/state before files.js had loaded');
  loadRest();
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.stack || e).split('\n').slice(0, 5).join('\n     ')); }
  }
  process.exit(failed ? 1 : 0);
})();

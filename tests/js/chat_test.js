// Runs chat.js against a real recorded Claude stream:  node tests/js/chat_test.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { install } = require('./dom');

const ROOT = path.resolve(__dirname, '..', '..');
install();

// the real h() from app.js
const app = fs.readFileSync(path.join(ROOT, 'gui/static/app.js'), 'utf8');
const hSrc = app.slice(app.indexOf('  function h(tag, props) {'), app.indexOf('  var FA_RE'));
const h = new Function(hSrc + '; return h;')();

const toasts = [];
function makeSW() {
  return {
    h, api: (...a) => global.apiImpl(...a), toast: (m) => toasts.push(m), fail: (e) => { throw e; },
    S: { settings: {}, active: null }, faNum: String, token: 't', project: () => ({ remote: '/home/esi/p' }),
    closeTab() {}, activate() {}, setupDrag() {}, isGlobalShortcut: () => false,
    confirmDlg: () => Promise.resolve(true), openSession() {}, showMenu() {}, renameTab() {},
    notify() {}, dockApproval() {}, undockApproval() {}, clearApprovalDock() {}, pickClaudeSession() {}, layoutItemsFor: () => [], viewImage(src) { global.viewed = src; },
    tabEl(tab) { tab.ttlEl = h('span', { class: 'ttl' }, tab.info.title); tab.el = h('div', { class: 'tab' }, tab.ttlEl); }
  };
}
global.apiImpl = () => Promise.resolve({});
global.SW = makeSW();
// dictation: a fake Chrome recognizer
const recs = [];
global.webkitSpeechRecognition = class {
  constructor() { this.started = 0; this.aborted = 0; recs.push(this); }
  start() { this.started++; } stop() { if (this.onend) this.onend(); } abort() { this.aborted++; }
  say(text, fin) { const r = [{ transcript: text }]; r.isFinal = fin; this.onresult({ resultIndex: 0, results: [r] }); }
};
require(path.join(ROOT, 'gui/static/voice.js'));
require(path.join(ROOT, 'gui/static/chat.js'));
const { ChatTab } = global.SWChat;
global.SWChat.instant = true;     // no typewriter delay in most tests

function newTab() {
  const tab = new ChatTab({ id: 'c1', title: 'Claude · p', spec: { kind: 'chat', project: 'p', where: 'server' }, alive: true });
  global.SW.S.active = tab;
  const ws = global.sockets[global.sockets.length - 1];
  return { tab, feed: (m) => ws.onmessage({ data: JSON.stringify(m) }), ws };
}
const byClass = (el, c) => el.querySelectorAll('.' + c);

const tests = {
  async 'connect PC offers the current sync before mounts and excludes other syncs'() {
    const { tab } = newTab();
    const modal = SW.openModal, projects = SW.S.projects;
    let body;
    try {
      const p = { name: 'p', source: 'mutagen', localExists: true, local: '/tmp/p', remote: '/srv/p' };
      SW.S.projects = [{ ...p, name: 'mount', source: 'manual', localOnly: 'mine', remote: '~/.simab-mnt/mount' },
        { ...p, name: 'other' }, p];
      SW.openModal = opts => { body = opts.body[0]; return { close() {} }; };
      tab.connectPC();
      assert.strictEqual(byClass(body, 'btn').length, 2);
      assert.ok(byClass(body, 'btn')[0].textContent.includes('p · Sync'));
    } finally { SW.openModal = modal; SW.S.projects = projects; }
  },
  async 'connect PC selects only a local mount and keeps the tab'() {
    const { tab } = newTab();
    const old = global.apiImpl, modal = SW.openModal, projects = SW.S.projects;
    let body, request;
    try {
      const p = { name: 'pc', localOnly: 'mine', localExists: true, local: '/tmp/p', remote: '~/.simab-mnt/pc' };
      SW.S.projects = [p, { ...p, elsewhere: true }, { ...p, remote: '/srv/p' }];
      SW.openModal = opts => { body = opts.body[0]; return { close() {} }; };
      global.apiImpl = async (...args) => { request = args; return { spec: { project: 'pc' } }; };
      tab.connectPC();
      assert.strictEqual(byClass(body, 'btn').length, 1);
      byClass(body, 'btn')[0].click();
      await Promise.resolve(); await Promise.resolve();
      assert.deepStrictEqual(request, ['POST', 'sessions/c1/connect-pc', { project: 'pc' }]);
      assert.strictEqual(tab.info.spec.project, 'pc');
    } finally { global.apiImpl = old; SW.openModal = modal; SW.S.projects = projects; }
  },
  'permission cards summarize long commands and keep full details folded'() {
    const { tab, feed } = newTab();
    const command = 'docker exec -i provider node -e ' + 'const database = require("better-sqlite3"); '.repeat(30);
    feed({ t: 'e', e: { type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'Bash',
      input: { command: command } } } });
    const card = tab.perms.p1;
    assert.ok(card.querySelector('.perm-review'), 'full request is available in a disclosure');
    assert.ok(card.querySelector('.perm-title').textContent.length < 160, 'the visible command summary stays short');
    assert.strictEqual(card.querySelector('.perm-review').open, false, 'large command is folded initially');
    tab.dispose();
  },
  async 'saved messages append to the project draft without sending'() {
    const { tab } = newTab();
    const old = global.apiImpl, modal = global.SW.openModal;
    let body, closed = false;
    try {
      global.SW.openModal = opts => { body = opts.body; return { close() { closed = true; } }; };
      global.apiImpl = async (method, url, data) => {
        assert.deepStrictEqual([method, url, data.action], ['POST', 'saved-messages/p', 'list']);
        return { items: [{ text: 'اول' }, { title: 'نمونه', text: 'دوم\nnext' }] };
      };
      tab.ta.value = 'draft';
      tab.ta.dispatchEvent = event => tab.ta.dispatch(event.type);
      await tab.savedMessages();
      assert.ok(byClass(body, 'saved-text')[1].textContent.includes('نمونه'));
      byClass(body, 'saved-text')[1].click();
      assert.strictEqual(tab.ta.value, 'draft\nدوم\nnext');
      assert.strictEqual(tab.ta.selectionStart, tab.ta.value.length);
      assert.ok(closed);
    } finally { global.apiImpl = old; global.SW.openModal = modal; }
  },
  async 'Sandbox setup requires a confirmed live Codex warning'() {
    const { tab } = newTab();
    tab.agent = 'codex-server';
    const old = global.apiImpl, confirm = SW.confirmDlg, calls = [];
    try {
      global.apiImpl = async (...args) => { calls.push(args); return { enabled: true }; };
      const msg = "Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.";
      tab.notice('System warning', msg, true);
      tab.notice('System warning', msg);
      const buttons = tab.msgs.querySelectorAll('button').filter(b => b.textContent === 'Enable sandbox');
      assert.strictEqual(buttons.length, 1);
      SW.confirmDlg = async () => false;
      buttons[0].click(); await Promise.resolve();
      assert.strictEqual(calls.length, 0);
      SW.confirmDlg = async () => true;
      buttons[0].click(); await Promise.resolve(); await Promise.resolve();
      assert.deepStrictEqual(calls, [['POST', 'codex-sandbox', { project: 'p' }]]);
      assert.match(buttons[0].textContent, /Verified/);
    } finally { global.apiImpl = old; SW.confirmDlg = confirm; }
  },
  async 'Trust only the live mounted Codex server project after confirmation'() {
    const { tab } = newTab();
    const old = global.SW.project, oldApi = global.apiImpl, confirm = global.SW.confirmDlg;
    const calls = [];
    try {
      global.SW.project = () => ({ remote: '~/.simab-mnt/p' });
      global.apiImpl = async (...a) => { calls.push(a); return { trusted: 1 }; };
      tab.agent = 'codex-server';
      const text = 'Policies disabled until the project is trusted. /home/test/.simab-mnt/p/.codex';
      tab.notice('System warning', text, true);
      tab.notice('System warning', text.replace('/p/', '/other/'));
      tab.notice('System warning', text);
      const buttons = tab.msgs.querySelectorAll('button').filter(b => b.textContent === 'Trust project');
      assert.strictEqual(buttons.length, 1);
      global.SW.confirmDlg = async () => false;
      buttons[0].click(); await Promise.resolve();
      assert.strictEqual(calls.length, 0);
      global.SW.confirmDlg = async () => true;
      buttons[0].click(); await Promise.resolve();
      assert.deepStrictEqual(calls, [['POST', 'codex-trust', { project: 'p' }]]);
      const warning = 'Under-development features enabled: default_mode_request_user_input. Set suppress_unstable_features_warning = true';
      tab.notice('System warning', warning, true);
      tab.notice('Safety warning', warning);
      tab.notice('System warning', warning);
      const quiet = tab.msgs.querySelectorAll('button').filter(b => b.textContent === 'Trust');
      assert.strictEqual(quiet.length, 1);
      quiet[0].click(); await Promise.resolve();
      assert.deepStrictEqual(calls[1], ['POST', 'codex-trust', { project: 'p', quietOnly: true }]);
    } finally { global.SW.project = old; global.apiImpl = oldApi; global.SW.confirmDlg = confirm; }
  },
  'Safety cards preserve text and mark only live inactive chats'() {
    const { tab } = newTab();
    tab.inView = () => false;
    tab.replaying = true;
    tab.onEvent({type:'system', subtype:'api_retry', attempt:2, retry_delay_ms:1200});
    assert.ok(tab.msgs.textContent.includes('1200 ms'));
    assert.ok(!tab.el.classList.contains('has-warning'));
    tab.replaying = false;
    const message = 'x'.repeat(800) + '<end>';
    tab.onEvent({type:'_notice', title:'Policy violation', text:message, errorMessage:message});
    tab.onEvent({type:'result', is_error:true, result:message});
    assert.ok(tab.el.classList.contains('has-warning'));
    assert.strictEqual(tab.msgs.textContent.split(message).length, 2);
    tab.onEvent({type:'result', is_error:true, result:message + 'tail', permission_denials:[{tool_name:'Read'}]});
    assert.ok(tab.msgs.textContent.includes(message + 'tail'));
    assert.ok(tab.msgs.textContent.includes('Permission denied'));
  },
  'Claude refusal appears once across stream and result'() {
    const { tab } = newTab();
    tab.onEvent({type:'stream_event', event:{type:'message_delta',delta:{stop_reason:'refusal'}}});
    tab.onEvent({type:'result',stop_reason:'refusal',is_error:true,errors:['Provider explanation']});
    assert.strictEqual(tab.msgs.textContent.split('Response declined').length, 2);
    assert.ok(tab.msgs.textContent.includes('Provider explanation'));
  },
  'Permission cards expose network context and Claude blocked paths'() {
    const { tab } = newTab();
    tab.onEvent({type:'control_request', request_id:'n', request:{subtype:'can_use_tool',tool_name:'Bash',
      input:{command:'echo test',network:{host:'test.invalid'}},blocked_path:'/example',message:'Check access'}});
    for (const piece of ['test.invalid','/example','Check access']) assert.ok(tab.perms.n.textContent.includes(piece));
  },
  'Composer groups native pickers, attachment and conversation controls'() {
    const { tab } = newTab();
    const bar = tab.composerEl.querySelector('.cbar');
    assert.strictEqual(byClass(bar, 'cb-picker').length, 3);
    assert.strictEqual(tab.composerEl.parentNode, tab.pane);
    const css = fs.readFileSync(path.join(__dirname, '../../gui/static/app.css'), 'utf8');
    assert.ok(css.includes('.pane.chat .cbox:focus-within'));
    assert.ok(css.includes('@container composer'));
    assert.strictEqual(bar.querySelector('.pick-model').querySelector('select'), tab.modelSel);
    assert.strictEqual(bar.querySelector('.clip').tagName, 'BUTTON');
    assert.strictEqual(bar.querySelector('.cb-hist').getAttribute('aria-label'), 'Past conversations');
    assert.strictEqual(bar.querySelector('.cb-new').getAttribute('aria-label'), 'New chat');
  },
  'Idle Codex setup clears stale work timers without clearing real work'() {
    const { tab } = newTab();
    tab.codex = true; tab.conn = 'online'; tab.busy = false;
    tab.phaseKind = 'work'; tab.lastEventAt = tab.turnStart = Date.now() - 150000;
    tab.codexState('ready');
    assert.strictEqual(tab.phaseKind, 'idle');
    assert.strictEqual(tab.turnStart, 0);
    assert.ok(tab.stuckEl.classList.contains('hidden'));
    tab.busy = true; tab.setPhase('work', 'thinking…');
    tab.codexState('ready');
    assert.strictEqual(tab.phaseKind, 'work');
  },
  'Draft shortcuts, paths and text files stay editable before sending'() {
    const { tab } = newTab();
    tab.welcome.querySelector('button').click();
    assert.match(tab.ta.value, /project/);
    const type = 'application/x-simab-file';
    tab.dropFiles({ preventDefault() {}, stopPropagation() {}, dataTransfer: {
      types: [type], getData: () => JSON.stringify({ project: 'p', path: 'a b.md' }) } });
    assert.match(tab.ta.value, /@"a b.md"/);
    const save = global.FileReader;
    try {
      global.FileReader = class { readAsText() { this.result = 'hello'; this.onload(); } };
      tab.addFiles([{ name: 'notes.md', type: 'text/plain', size: 5 }]);
      assert.strictEqual(tab.attachments[0].text, 'hello');
    } finally { global.FileReader = save; }
  },
  'Reported context, usage and turn changes remain separate'() {
    const { tab } = newTab();
    tab.onEvent({ type: '_context', used: 25, limit: 100 });
    assert.strictEqual(tab.ctxEl.textContent, '25%');
    tab.onEvent({ type: '_codex_limits', limits: { primary: { windowDurationMins: 300, usedPercent: 0 } } });
    assert.strictEqual(tab.limitBtn.textContent, '5h 0%');
    tab.onEvent({ type: '_turn_diff', diff: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n-old\n+new\n+next' });
    tab.turnFilesLine();
    tab.turnFilesLine();
    assert.deepStrictEqual(byClass(tab.msgs, 'turn-diff').map(x => x.textContent), ['+2 −1 · Diff']);
  },
  'Consecutive tools collapse together and preserve each card'() {
    const { tab } = newTab();
    for (const name of ['Read', 'Bash']) tab.onEvent({ type: 'assistant', message: { id: name,
      content: [{ type: 'tool_use', id: name, name, input: { file_path: 'x', command: 'pwd' } }] } });
    const run = tab.msgs.querySelector('.activity-run');
    assert.strictEqual(byClass(run, 'tool-card').length, 2);
    assert.match(run.textContent, /1 read · 1 command/);
  },
  'Missing Codex history offers recovery and keeps the draft'() {
    const tab = new ChatTab({ id: 'missing', title: 'Codex', spec: { kind: 'chat', agent: 'codex', resume: 'old' }, alive: true });
    tab.ta.value = 'draft';
    tab.onEvent({ type: '_codex_setup', issue: 'connection', text: 'no rollout found for thread id' });
    assert.match(tab.setupCard.textContent, /Saved chat not found/);
    let history = 0, fresh = 0;
    tab.historyMenu = () => history++;
    tab.newChat = () => fresh++;
    const buttons = byClass(tab.setupCard, 'btn');
    buttons.find(b => b.textContent === 'Past conversations').click();
    buttons.find(b => b.textContent === 'New chat').click();
    assert.deepStrictEqual([history, fresh, tab.ta.value], [1, 1, 'draft']);
  },
  'Codex setup: blocks send, preserves drafts, opens the right terminal and retries once'() {
    const open = SW.openSession;
    try {
      for (const agent of ['codex', 'codex-server']) {
        const tab = new ChatTab({ id: agent, title: 'Codex', spec: { kind: 'chat', agent, agentName: 'Codex', project: 'p' }, alive: true });
        tab.conn = 'online';
        tab.onMessage({ t: 's', state: { alive: true }, events: [] });
        const sent = [];
        tab.send = m => { sent.push(m); return true; };
        tab.ta.value = 'سلام';
        tab.attachments = [{ type: 'image/png', data: 'AA==', url: 'data:image/png;base64,AA==' }];
        tab.submit();
        assert.strictEqual(sent.length, 0);
        const issue = { type: '_codex_setup', issue: 'login', text: 'Codex login required' };
        tab.onEvent(issue);
        tab.onEvent(issue);
        tab.onEvent({ type: '_exit', code: 127 });
        assert.strictEqual(byClass(tab.msgs, 'codex-setup').length, 1);
        assert.strictEqual(byClass(tab.msgs, 'err').length, 0);
        assert.strictEqual(tab.setupCard.textContent.includes('--device-auth'), agent === 'codex-server');
        assert.ok(tab.actionBtn.disabled);
        tab.submit();
        assert.strictEqual(sent.length, 0);
        assert.strictEqual(tab.ta.value, 'سلام');
        assert.strictEqual(tab.attachments.length, 1);
        let spec, restarts = 0;
        SW.openSession = s => { spec = s; };
        tab.restart = () => { restarts++; };
        const actions = tab.setupCard.querySelector('.setup-actions').children;
        actions[0].click();
        assert.strictEqual(spec.where, agent === 'codex-server' ? 'server' : 'local');
        actions[1].click();
        assert.strictEqual(restarts, 1);
        tab.onEvent({ type: '_restart' });
        assert.ok(tab.actionBtn.disabled);
        tab.onEvent({ type: '_init', info: {} });
        assert(!tab.actionBtn.disabled);
        assert(!tab.setupCard);
        assert.strictEqual(sent.length, 0);
        tab.submit();
        assert.strictEqual(sent.filter(m => m.t === 'send').length, 1);
        assert.strictEqual(sent[0].content[1].text, 'سلام');
      }
    } finally { SW.openSession = open; }
  },
  'Codex setup: a queued task becomes an unsent draft when login is needed'() {
    const tab = new ChatTab({ id: 'login', title: 'Codex', spec: { kind: 'chat', agent: 'codex-server', agentName: 'Codex' }, alive: true });
    tab.stateSeen = true;
    tab.conn = 'online';
    const sent = [];
    tab.send = m => { sent.push(m); return true; };
    tab.queueSend('Review files');
    assert.strictEqual(sent.length, 0);
    tab.onEvent({ type: '_codex_setup', issue: 'login' });
    assert.strictEqual(tab.ta.value, 'Review files');
    tab.onEvent({ type: '_restart' });
    tab.onEvent({ type: '_init', info: {} });
    assert.strictEqual(tab.ta.value, 'Review files');
    assert.strictEqual(sent.length, 0);
  },
  'Codex: same composer, model and effort, local and server'() {
    for (const agent of ['codex', 'codex-server']) {
      const tab = new ChatTab({ id: agent, title: 'Codex', spec: { kind: 'chat', agent, agentName: 'Codex' }, alive: true });
      assert(tab.ta.getAttribute('placeholder').includes('Codex'));
      assert(!tab.effortSel.classList.contains('hidden'));
      tab.applyInit({ models: [{ value: 'gpt-test', displayName: 'GPT Test' }] });
      assert(tab.modelSel.textContent.includes('GPT Test'));
      tab.applyInit({ commands: [{ name: 'audit', skill: true }] });
      tab.ta.value = '/';
      tab.slashPopup();
      assert(tab.slashEl.textContent.includes('/model'));
      tab.pickSlash(tab.slashItems.findIndex(x => x.c && x.c.name === 'skills'));
      assert.strictEqual(tab.slashItems.length, 1);
      tab.pickSlash(0);
      assert.strictEqual(tab.ta.value, '$audit ');
      tab.onEvent({ type: '_codex_skills', commands: [{ name: 'lint', skill: true }] });
      assert.strictEqual(tab.commands[0].name, 'lint');
      tab.onEvent({ type: '_codex_child', id: 'child', prompt: 'inspect', status: 'running' });
      tab.onEvent({ type: '_codex_child', id: 'child', status: 'completed' });
      assert.strictEqual(tab.codexChildren.get('child').prompt, 'inspect');
      assert.strictEqual(tab.codexChildren.size, 1);
      const sent = [];
      tab.sendText = text => sent.push(text);
      for (const command of ['review', 'compact', 'init']) {
        tab.ta.value = '/' + command;
        tab.slashPopup();
        tab.pickSlash(0);
      }
      assert.deepStrictEqual(sent.slice(0, 2), ['/review', '/compact']);
      assert.match(sent[2], /AGENTS.md/);
      assert(!tab.modelSel.textContent.includes('Opus'));
    }
  },
  'running sessions: parent first, its chats under it'() {
    const L = [
      { sessionId: 'c1', relay: 'k1', parent: 'p' }, { sessionId: 'lone', relay: '', parent: '' },
      { sessionId: 'g', relay: 'k3', parent: 'k1' }, { sessionId: 'c2', relay: 'k2', parent: 'p' },
      { sessionId: 'P', relay: 'p', parent: 'gone' }, { sessionId: 'loopA', relay: 'a', parent: 'b' }, { sessionId: 'loopB', relay: 'b', parent: 'a' }];
    const t = global.SWChat.runTree(L);
    assert.deepStrictEqual(t.map(r => r.x.sessionId + ':' + r.depth + ':' + r.kids),
      ['P:0:2', 'c1:1:1', 'g:2:0', 'c2:1:0', 'lone:0:0', 'loopA:0:1', 'loopB:1:1']);
  },
  async 'Claude asks: a Translate button puts the Persian under the question; the answer stays the original'() {
    let card = null;
    global.SWTranslate = { ready: () => true, loaded: () => Promise.resolve(), english: () => false, original: () => '', localize: () => {}, translateCard: (c) => { card = c; return Promise.resolve(); } };
    try {
      const { tab, feed } = newTab();
      feed({ t: 'e', e: { type: 'control_request', request_id: 'qt', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
        input: { questions: [{ question: 'Which project?', options: [{ label: 'avahesab' }, { label: 'cheshmeh' }] }] } } } });
      const btn = tab.msgs.querySelector('.q-tr');
      assert.ok(btn, 'the button is there');
      btn.click();
      assert.ok(card && card.contains(btn), 'the whole card is translated');
      await new Promise((r) => setImmediate(r));
      assert.strictEqual(tab.msgs.querySelector('.q-tr'), null, 'gone once translated');
      tab.dispose();
    } finally { delete global.SWTranslate; }
    const { tab, feed } = newTab();
    feed({ t: 'e', e: { type: 'control_request', request_id: 'qn', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
      input: { questions: [{ question: 'Which?', options: [{ label: 'A' }] }] } } } });
    assert.strictEqual(tab.msgs.querySelector('.q-tr'), null, 'no translation provider: no button');
    tab.dispose();
  },
  async 'EN chat: a Persian prompt waits for its translation, goes out in English with the Persian under it; a failed translation keeps the text'() {
    const { tab, feed, ws } = newTab();
    const sent = [];
    ws.readyState = 1; ws.send = (m) => sent.push(JSON.parse(m));
    feed({ t: 's', state: { alive: true }, events: [] });
    tab.conn = 'online'; tab.english = true;
    let ok = true; const said = {};
    global.SWTranslate = { ready: () => true, hasFa: (t) => /[؀-ۿ]/.test(t),
      remember: (en, fa) => { said[en] = fa; }, original: (en) => said[en] || '',
      toEn: (t) => ok ? Promise.resolve('fix the bug') : Promise.reject(new Error('HTTP 502')) };
    try {
      tab.ta.value = 'باگ را درست کن';
      tab.submit();
      assert.strictEqual(sent.length, 0, 'waits for the translation');
      tab.submit();                                   // Enter again while translating: the Persian must not slip out
      assert.strictEqual(sent.length, 0, 'second Enter does not send the original');
      await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
      assert.deepStrictEqual(sent.map((m) => m.content[0].text), ['fix the bug'], 'the English goes out by itself');
      assert.match(sent[0].content[1].text, /^<system-reminder>.*reply in English only/, 'Claude is told to answer in English');
      assert.strictEqual(tab.ta.value, '');
      const um = tab.msgs.querySelectorAll('.umsg'); const last = um[um.length - 1];
      assert.strictEqual(last.querySelector('.ubody').textContent, 'fix the bug');
      assert.strictEqual(last.querySelector('.ufa').textContent, 'باگ را درست کن', 'my Persian under the English');
      assert.strictEqual(said['fix the bug'], 'باگ را درست کن', 'remembered for reload');
      ok = false; sent.length = 0;
      tab.ta.value = 'دوباره';
      tab.submit();
      await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
      assert.strictEqual(sent.length, 0); assert.strictEqual(tab.ta.value, 'دوباره'); assert.ok(!tab.trBusy);
      tab.english = false; tab.submit();
      assert.deepStrictEqual(sent.map((m) => m.content[0].text), ['دوباره'], 'EN off: sent as written');
    } finally { delete global.SWTranslate; }
  },
  'API error: shown once (no duplicate synthetic answer), with a plain reason and a Retry that resends the last message'() {
    const { tab, feed, ws } = newTab();
    const sent = [];
    ws.readyState = 1; ws.send = (m) => sent.push(JSON.parse(m));
    feed({ t: 's', state: { alive: true }, events: [] });
    tab.conn = 'online';
    tab.ta.value = 'fix windows';
    tab.submit();
    feed({ t: 'e', e: { type: 'user', message: { role: 'user', content: 'fix windows' } } });
    const err = "API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)";
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'x1', model: '<synthetic>', content: [{ type: 'text', text: err }] } } });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', is_error: true, result: err, duration_ms: 1000 } });
    assert.strictEqual(byClass(tab.msgs, 'amsg').length, 0, 'the synthetic answer is not shown');
    const line = byClass(tab.msgs, 'result-line')[0];
    assert.match(line.textContent, /server could not reach Claude/);
    tab.ta.value = 'half typed';
    sent.length = 0;
    line.querySelector('.rl-retry').onclick();
    assert.strictEqual(sent[0].t, 'send');
    assert.strictEqual(sent[0].content[0].text, 'fix windows');
    assert.strictEqual(tab.ta.value, 'half typed', 'what you were typing stays');
    assert.strictEqual(tab.apiErrorHint('API Error: 529 overloaded').slice(0, 6), 'Claude');
    assert.strictEqual(tab.apiErrorHint('some other failure'), '');
  },
  'read aloud: ▶ read under an answer reads that turn (no tools, no code); again = stop; menu reads a message'() {
    const read = [];
    let stopped = 0, onEnd = null;
    global.speechSynthesis = {};
    global.SWSound = global.window.SWSound = { read(t, f) { read.push(t); onEnd = f; return ['x']; }, stopReading() { stopped++; if (onEnd) { const f = onEnd; onEnd = null; f(); } },
      isReading: () => !!onEnd, langOf: () => 'en', hasVoice: () => true };
    const { tab, feed } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    feed({ t: 'e', e: { type: 'user', message: { role: 'user', content: 'go' } } });
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'a1', content: [{ type: 'text', text: 'First part.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } } });
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'a2', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'Second **part**.' }] } } });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'Second part.', duration_ms: 1000 } });
    const btn = byClass(tab.msgs, 'rl-read')[0];
    assert.ok(btn, 'a read button on the result line');
    btn.onclick();
    assert.deepStrictEqual(read, ['First part.\n\nSecond **part**.']);
    assert.strictEqual(btn.textContent, '■ stop');
    btn.onclick();
    assert.strictEqual(stopped, 1);
    assert.strictEqual(btn.textContent, '▶ read');
    // right click on one message: only that one
    let items = null;
    global.SW.showMenu = (x, y, it) => { items = it; };
    const second = byClass(tab.msgs, 'amsg')[1];
    tab.menu(0, 0, [], second.querySelector('.md') || second);
    assert.strictEqual(items[0].label, 'Read aloud');
    items[0].action();
    assert.strictEqual(read[1], 'Second **part**.');
    tab.menu(0, 0, [], null);
    assert.strictEqual(items[0].label, 'Stop reading');
    items[0].action();
    tab.menu(0, 0, [], null);
    assert.strictEqual(items[0].label, 'Read the last answer aloud');
    global.SW.showMenu = () => {};
    delete global.speechSynthesis; delete global.SWSound;
  },

  'sounds: a different one per state, only for a chat you are not looking at'() {
    const played = [];
    global.SW.sound = (kind, tab) => played.push([kind, tab.info.spec.project]);
    const { tab, feed } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'x' } });
    assert.deepStrictEqual(played, [], 'in view: quiet');
    global.SW.S.active = null;                                    // looking at another tab
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'x' } });
    feed({ t: 'e', e: { type: 'result', subtype: 'error_during_execution', is_error: true } });
    feed({ t: 'e', e: { type: 'control_request', request_id: 'b1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } } });
    feed({ t: 'e', e: { type: '_perm_done', request_id: 'b1', allow: true } });
    feed({ t: 'e', e: { type: 'control_request', request_id: 'q9', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
      input: { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] } } } });
    feed({ t: 'e', e: { type: '_perm_done', request_id: 'q9', allow: true } });
    feed({ t: 'e', e: { type: 'control_request', request_id: 'p9', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: 'x' } } } });
    assert.deepStrictEqual(played.map((x) => x[0]), ['done', 'error', 'permission', 'question', 'plan']);
    assert.strictEqual(played[0][1], 'p');
    delete global.SW.sound;
    tab.dispose();
  },
  'composer mic: dictation fills the message box, sending stops it'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    ws.onopen && ws.onopen();
    const mic = tab.composerEl.querySelector('.cb-mic');
    assert.ok(mic, 'a mic in the composer bar');
    assert.strictEqual(mic.nextElementSibling, tab.actionBtn, 'right before Send');
    assert.strictEqual(tab.ta.getAttribute('data-voice-to-text'), '1', 'no second floating mic on the chat box');
    tab.ta.value = 'متن';
    mic.click();
    const rec = recs[recs.length - 1];
    assert.strictEqual(rec.lang, 'fa-IR');
    assert.ok(mic.classList.contains('vtt-rec'));
    tab.ta.scrollHeight = 80;
    rec.say('سلام کلود', false);
    assert.strictEqual(tab.ta.value, 'متن سلام Claude', 'live text in the box');
    assert.strictEqual(tab.ta.style.height, '82px', 'the box grows with it');
    rec.say('سلام کلود', true);
    tab.submit();
    const sent = ws.sent.filter((m) => m.t === 'send').pop();
    assert.strictEqual(sent.content[0].text, 'متن سلام Claude');
    assert.strictEqual(tab.ta.value, '', 'nothing written back after sending');
    assert.ok(!mic.classList.contains('vtt-rec'), 'stopped');
    assert.strictEqual(rec.aborted, 1);
    tab.dispose();
  },
  'model: Opus 5.5 by default, no vague "default model"; effort medium'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 's', events: [], state: { alive: true, busy: false, model: '', effort: 'medium' } });
    assert.strictEqual(tab.modelSel.value, 'opus');
    assert.strictEqual(tab.effortSel.value, 'medium');
    tab.applyInit({ models: [{ value: 'default', displayName: 'Default (recommended)' }, { value: 'opus', displayName: 'Opus 5.5' }, { value: 'sonnet', displayName: 'Sonnet 5.5' }] });
    const opts = tab.modelSel.querySelectorAll('option').map(o => o.value);
    assert.deepStrictEqual(opts, ['opus', 'sonnet']);
    assert.strictEqual(tab.modelSel.value, 'opus');
    tab.effortSel.value = 'high';
    tab.effortSel.listeners.change.forEach(f => f({}));
    assert.deepStrictEqual(ws.sent[ws.sent.length - 1], { t: 'effort', effort: 'high' });
    feed({ t: 'e', e: { type: '_effort', effort: 'xhigh' } });
    assert.strictEqual(tab.effortSel.value, 'xhigh');
  },
  'the tab shows the name Claude gave the conversation'() {
    const { tab, feed } = newTab();
    feed({ t: 's', events: [], state: { alive: true, busy: false } });
    let renders = 0;
    global.SW.renderTitle = () => { renders++; };
    feed({ t: 'title', title: 'Login page focus on Safari' });
    assert.strictEqual(tab.info.title, 'Login page focus on Safari');
    assert.strictEqual(tab.ttlEl.textContent, 'Login page focus on Safari');
    assert.ok(tab.el.title.indexOf('Login page focus on Safari') === 0);
    assert.strictEqual(renders, 1);
    delete global.SW.renderTitle;
  },
  'reply of a real stream is shown once'() {
    const { tab, feed } = newTab();
    const stream = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/chat_stream_fa.json'), 'utf8'));
    stream.forEach(feed);
    const answers = byClass(tab.msgs, 'amsg');
    assert.strictEqual(answers.length, 1, 'one assistant block');
    assert.match(answers[0].textContent, /سلام/);
    assert.strictEqual(byClass(answers[0], 'live-text').length, 0, 'live draft replaced by the final text');
    assert.strictEqual(byClass(answers[0], 'md').length, 1);
    assert.strictEqual(byClass(tab.msgs, 'umsg').length, 1);
    assert.strictEqual(byClass(tab.msgs, 'result-line').length, 1);
    assert.strictEqual(tab.busy, false);
  },

  'Local only chat shows its connections, round trip and colour'() {
    const old = global.SW.project;
    global.SW.project = () => ({ remote: '/home/esi/p', localOnly: 'dev1' });
    try {
      const { tab } = newTab();
      tab.info.spec.relay = 'aaaaaaaaaaaaaaaa';
      tab.paintLink({ state: 'connected', rtt: 300, chats: { aaaaaaaaaaaaaaaa: { n: 1, rtt: 90 } } });
      assert.strictEqual(tab.linkEl.className, 'chat-link q-fast');
      assert.match(tab.linkEl.textContent, /1 conn · 90 ms · fast/);
      tab.paintLink({ state: 'connected', rtt: 500, chats: {} });          // before its first ping: the link's
      assert.match(tab.linkEl.textContent, /0 conns · 500 ms · bad/);
      tab.paintLink({ state: 'connected', rtt: 200, chats: {} });
      assert.strictEqual(tab.linkEl.className, 'chat-link q-slow');
      tab.paintLink({ state: 'off', rtt: null, chats: {} });
      assert.match(tab.linkEl.textContent, /offline/);
      global.SW.S.web = true;                                               // web / phone: shown too
      tab.paintLink({ state: 'connected', web: true, rtt: null, chats: { aaaaaaaaaaaaaaaa: { n: 1, rtt: 300 } } });
      assert.match(tab.linkEl.textContent, /1 conn · 300 ms · slow/);
      delete global.SW.S.web;
      global.SW.project = () => ({ remote: '/home/esi/p' });              // a server project: no badge
      tab.paintLink({ state: 'connected', rtt: 50, chats: {} });
      assert.ok(tab.linkEl.classList.contains('hidden'));
    } finally { global.SW.project = old; }
  },

  'result line shows the model\'s share of the time'() {
    const { tab, feed } = newTab();
    feed({ t: 'e', e: { type: 'result', subtype: 'success', duration_ms: 4200, duration_api_ms: 3600, num_turns: 1 } });
    assert.match(byClass(tab.msgs, 'result-line')[0].textContent, /4\.2s \(model 3\.6s\)/);
  },

  'text streams in while typing (before the final message)'() {
    const { tab, feed } = newTab();
    const se = (event) => feed({ t: 'e', e: { type: 'stream_event', event, parent_tool_use_id: null } });
    se({ type: 'message_start', message: { id: 'm1' } });
    se({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    se({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'سلام، ' } });
    se({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'خوبم' } });
    assert.strictEqual(byClass(tab.msgs, 'live-text')[0].textContent, 'سلام، خوبم');
    assert.strictEqual(tab.busy, true);
  },

  'thinking + text + tool: final message replaces drafts, tool result fills the card'() {
    const { tab, feed } = newTab();
    const se = (event) => feed({ t: 'e', e: { type: 'stream_event', event, parent_tool_use_id: null } });
    const asst = (content) => feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content } } });
    se({ type: 'message_start', message: { id: 'm1' } });
    se({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
    asst([{ type: 'thinking', thinking: '' }]);
    se({ type: 'content_block_stop', index: 0 });
    se({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
    se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'بررسی می‌کنم' } });
    asst([{ type: 'text', text: 'بررسی می‌کنم' }]);
    se({ type: 'content_block_stop', index: 1 });
    se({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'Bash' } });
    asst([{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }]);
    se({ type: 'content_block_stop', index: 2 });
    feed({ t: 'e', e: { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a.txt' }] } } });
    const g = byClass(tab.msgs, 'amsg')[0];
    assert.strictEqual(byClass(g, 'live-text').length, 0);
    assert.strictEqual(byClass(g, 'md').length, 1);
    assert.strictEqual(byClass(g, 'tool-card').length, 1, 'one tool card, the draft card is gone');
    assert.match(byClass(g, 'tool-result')[0].textContent, /a\.txt/);
    assert.strictEqual(byClass(g, 'thinking').length, 0, 'empty thinking is not shown');
  },

  'question card answers with the extension format'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 'e', e: { type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
      input: { questions: [{ question: 'کدام؟', header: 'انتخاب', multiSelect: false, options: [{ label: 'اول' }, { label: 'دوم' }] }] } } } });
    const opts = byClass(tab.msgs, 'q-opt');
    assert.strictEqual(opts.length, 2);
    opts[1].click();
    const sent = ws.sent[ws.sent.length - 1];
    assert.deepStrictEqual(sent, { t: 'perm', id: 'q1', allow: true, always: false, message: '', input: { answers: { 'کدام؟': 'دوم' } } });
  },

  'several questions: one step at a time, back and forth, then review and submit'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 'e', e: { type: 'control_request', request_id: 'q2', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
      input: { questions: [
        { question: 'رنگ؟', header: 'Colour', options: [{ label: 'سبز' }, { label: 'آبی' }] },
        { question: 'Features?', header: 'Feat', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }] } } } });
    const card = byClass(tab.msgs, 'q-card')[0];
    const blocks = byClass(card, 'q-block').filter((b) => !b.classList.contains('q-review'));
    const shown = () => blocks.map((b, i) => b.classList.contains('hidden') ? null : i).filter((x) => x !== null);
    const steps = byClass(card, 'q-step');
    assert.strictEqual(steps.length, 3, 'a step per question + Submit');
    assert.deepStrictEqual(shown(), [0], 'only the first question is shown');
    assert.ok(card.querySelector('.q-back').disabled);
    const sentBefore = ws.sent.length;
    byClass(blocks[0], 'q-opt')[1].click();                 // single choice: on to the next step
    assert.deepStrictEqual(shown(), [1]);
    assert.ok(steps[0].classList.contains('ok') && steps[1].classList.contains('on'));
    card.querySelector('.q-back').click();                   // back: the choice is kept
    assert.deepStrictEqual(shown(), [0]);
    assert.ok(byClass(blocks[0], 'q-opt')[1].classList.contains('on'));
    card.dispatch('keydown', { key: 'ArrowRight' });         // keys move between steps too
    assert.deepStrictEqual(shown(), [1]);
    byClass(blocks[1], 'q-opt')[0].click();                  // multi: stays on the step
    byClass(blocks[1], 'q-opt')[1].click();
    assert.deepStrictEqual(shown(), [1]);
    card.querySelector('.q-next').click();
    assert.deepStrictEqual(shown(), [], 'review step');
    const rows = byClass(card, 'q-row');
    assert.strictEqual(rows.length, 2);
    assert.match(rows[0].textContent, /آبی/);
    assert.match(rows[1].textContent, /A, B/);
    assert.strictEqual(ws.sent.length, sentBefore, 'nothing sent before the last step');
    rows[0].click();                                          // jump back from the review
    assert.deepStrictEqual(shown(), [0]);
    steps[2].click();
    card.querySelector('.q-next').click();                    // "Answer"
    assert.deepStrictEqual(ws.sent[ws.sent.length - 1].input, { answers: { 'رنگ؟': 'آبی', 'Features?': 'A, B' } });
    feed({ t: 'e', e: { type: '_perm_done', request_id: 'q2', allow: true, answers: { 'رنگ؟': 'آبی', 'Features?': 'A, B' } } });
    assert.deepStrictEqual(shown(), [0, 1], 'answered: every question visible in the history');
    assert.strictEqual(byClass(card, 'q-steps').length, 0);
  },

  'several questions: submitting with one unanswered goes to it'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 'e', e: { type: 'control_request', request_id: 'q3', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
      input: { questions: [{ question: 'one', options: [{ label: 'x' }] }, { question: 'two', options: [{ label: 'y' }] }] } } } });
    const card = byClass(tab.msgs, 'q-card')[0];
    const n = ws.sent.length;
    byClass(card, 'q-step')[2].click();
    assert.ok(byClass(card, 'q-row')[0].classList.contains('missing'));
    card.querySelector('.q-next').click();
    assert.strictEqual(ws.sent.length, n, 'not sent');
    assert.ok(!byClass(card, 'q-block')[0].classList.contains('hidden'), 'back at the unanswered question');
    card.dispatch('keydown', { key: '1' });                    // number keys pick an option
    assert.ok(!byClass(card, 'q-block')[1].classList.contains('hidden'));
  },

  'plan card: approve with auto-edit'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 'e', e: { type: 'control_request', request_id: 'p1', request: { subtype: 'can_use_tool', tool_name: 'ExitPlanMode', input: { plan: '## برنامه\n- یک' } } } });
    const card = byClass(tab.msgs, 'plan-card')[0];
    assert.match(card.textContent, /برنامه/);
    card.querySelector('.btn').click();
    const sent = ws.sent[ws.sent.length - 1];
    assert.strictEqual(sent.allow, true);
    assert.deepStrictEqual(sent.permissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  },

  'answer is shown from the result if no text block arrived'() {
    const { tab, feed } = newTab();
    feed({ t: 'e', e: { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'سلام' }] } } });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'سلام! خوبم.', duration_ms: 3100, num_turns: 1 } });
    const g = byClass(tab.msgs, 'amsg');
    assert.strictEqual(g.length, 1);
    assert.match(g[0].textContent, /خوبم/);
  },

  'no duplicate answer from the result when text was shown'() {
    const { tab, feed } = newTab();
    const stream = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/chat_stream_fa.json'), 'utf8'));
    stream.forEach(feed);
    assert.strictEqual(byClass(tab.msgs, 'amsg').length, 1);
  },

  'live status follows what Claude is doing'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 's', events: [], state: { alive: true, busy: false } });
    assert.strictEqual(tab.stText.textContent, 'ready');
    const se = (event) => feed({ t: 'e', e: { type: 'stream_event', event, parent_tool_use_id: null } });
    feed({ t: 'e', e: { type: 'system', subtype: 'status', status: 'requesting' } });
    assert.strictEqual(tab.stText.textContent, 'requesting…');
    assert.strictEqual(byClass(tab.msgs, 'sysline').length, 0, 'status is not written into the chat');
    se({ type: 'message_start', message: { id: 'm1' } });
    se({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
    assert.strictEqual(tab.stText.textContent, 'writing…');
    se({ type: 'message_delta', usage: { output_tokens: 1500 } });
    assert.match(tab.stExtra.textContent, /1\.5k tokens/);
    feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'npm test' } }] } } });
    assert.strictEqual(tab.stText.textContent, 'running Bash npm test');
    feed({ t: 'e', e: { type: 'control_request', request_id: 'q', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [] } } } });
    assert.strictEqual(tab.stText.textContent, 'waiting for your answer');
    assert.match(tab.statusEl.className, /wait/);
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'x' } });
    assert.strictEqual(tab.stText.textContent, 'ready');
    ws.onclose();
    assert.match(tab.stText.textContent, /no connection/);
  },

  async 'no connection: the box says so; after an app restart the tab opens the same Claude again'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 's', events: [{ type: 'system', subtype: 'init', session_id: '11111111-2222-3333-4444-555555555555' }], state: { alive: true, busy: true } });
    tab.info.spec.relay = 'abcdef0123456789';
    // the server lost its ssh to Claude: the status says it is reconnecting, not "working"
    feed({ t: 'e', e: { type: '_reconnect', code: 255 } });
    assert.match(tab.stText.textContent, /reconnecting to Claude/);
    feed({ t: 'e', e: { type: '_reconnected', running: true } });
    assert.doesNotMatch(tab.stText.textContent, /reconnecting/);
    // the browser lost the app: nothing can be sent, the text stays in the box
    const calls = [];
    global.apiImpl = (m, u, b) => {
      calls.push([m, u, b]);
      if (u === 'state') return Promise.resolve({ sessions: [] });             // restarted: this session is gone
      if (m === 'POST' && u === 'sessions') return Promise.resolve({ id: 'c9', title: 'Claude · p', alive: true, spec: Object.assign({ kind: 'chat', project: 'p', where: 'server' }, { relay: b.relay, resume: b.resume }) });
      return Promise.resolve({});
    };
    ws.onclose();
    assert.ok(tab.composerEl.classList.contains('offline'));
    assert.ok(tab.actionBtn.disabled);
    tab.ta.value = 'still here';
    toasts.length = 0;
    tab.submit();
    assert.strictEqual(tab.ta.value, 'still here');
    assert.match(toasts.pop(), /No connection/);
    await new Promise((r) => setTimeout(r, 450));
    const post = calls.find((c) => c[0] === 'POST' && c[1] === 'sessions');
    assert.ok(post, 'the conversation is opened again');
    assert.deepStrictEqual([post[2].resume, post[2].relay, post[2].project], ['11111111-2222-3333-4444-555555555555', 'abcdef0123456789', 'p']);
    assert.strictEqual(tab.id, 'c9');
    assert.ok(!tab.gone);
    const ws2 = global.sockets[global.sockets.length - 1];
    assert.match(ws2.url, /id=c9/);
    ws2.onopen();
    assert.ok(tab.actionBtn.disabled);
    assert.match(tab.stText.textContent, /Loading conversation/);
    ws2.onmessage({ data: JSON.stringify({ t: 's', state: { alive: true }, events: [] }) });
    assert.ok(!tab.composerEl.classList.contains('offline') && !tab.actionBtn.disabled);
    global.apiImpl = () => Promise.resolve({});
  },

  async 'a dropped connection reconnects with ONE socket: no message or tool shows twice'() {
    const { tab, ws } = newTab();
    ws.onopen();
    global.apiImpl = (m, u) => Promise.resolve(u === 'state' ? { sessions: [{ id: 'c1' }] } : {});
    const before = global.sockets.length;
    ws.readyState = 3;
    ws.onclose();                         // the tab's own reconnect is scheduled…
    tab.connect();                        // …and "connection back" reconnects at once
    tab.connect();
    await new Promise((r) => setTimeout(r, 450));
    assert.strictEqual(global.sockets.length - before, 1, 'one new socket only');
    const ws2 = global.sockets[global.sockets.length - 1];
    ws2.onopen();
    const user = { type: 'user', message: { role: 'user', content: 'hello there' } };
    ws2.onmessage({ data: JSON.stringify({ t: 's', state: { alive: true }, events: [user] }) });
    if (ws.onmessage) ws.onmessage({ data: JSON.stringify({ t: 'e', e: user }) });   // a late frame from the old one
    assert.strictEqual((tab.msgs.textContent.match(/hello there/g) || []).length, 1);
    global.apiImpl = () => Promise.resolve({});
  },

  async 'a new chat with no conversation yet just ends after an app restart'() {
    const { tab, ws } = newTab();
    ws.onopen();
    global.apiImpl = (m, u) => Promise.resolve(u === 'state' ? { sessions: [] } : {});
    ws.onclose();
    await new Promise((r) => setTimeout(r, 450));
    assert.ok(tab.gone);
    assert.match(tab.msgs.textContent, /no longer running/);
    assert.strictEqual(tab.stText.textContent, 'not running');
    global.apiImpl = () => Promise.resolve({});
  },

  'Codex MCP cards show the edited file, diff and command'() {
    const { tab, feed } = newTab();
    tab.codex = true;
    const args = { file_path: '/home/esi/p/web/app.ts', old_string: 'oldValue', new_string: 'newValue' };
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'tools', content: [
      { type: 'tool_use', id: 'edit', name: 'Edit', input: { path: '', arguments: args } },
      { type: 'tool_use', id: 'run', name: 'Run', input: { command: null, arguments: { command: 'git status' } } },
      { type: 'tool_use', id: 'json', name: 'mcp__simab_pc__Edit', input: { arguments: JSON.stringify(args) } }
    ] } } });
    for (const id of ['edit', 'json']) {
      assert.match(tab.cards[id].querySelector('.tsum').textContent, /app\.ts/);
      assert.match(tab.cards[id].querySelector('.tool-body').textContent, /oldValue.*newValue/s);
    }
    assert.strictEqual(tab.cards.run.querySelector('.tsum').textContent, 'git status');
    feed({ t: 'e', e: { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'edit', content: 'ok' },
      { type: 'tool_result', tool_use_id: 'json', is_error: true, content: 'failed' }
    ] } } });
    assert.strictEqual(tab.turnFiles[args.file_path], 1);
    assert.match(tab.turnPatches[0], /-oldValue.*\+newValue/s);
    tab.onEvent({ type: 'assistant', message: { id: 'shell', content: [
      { type: 'tool_use', id: 'shell', name: 'Run', input: { arguments: { arguments: '{"command":"git diff"}' } } }
    ] } });
    assert.match(tab.phaseText, /git diff/);
    tab.onEvent({ type: 'assistant', message: { id: 'native', content: [
      { type: 'tool_use', id: 'native', name: 'Edit', input: { file_path: '', old_string: '', new_string: '' } }
    ] } });
    tab.onEvent({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'native',
      content: JSON.stringify([{ path: 'a.js', diff: '-before\n+after' }]) }] } });
    assert.match(tab.cards.native.textContent, /a\.js.*-before.*\+after/s);
  },
  'after a turn: the files Claude changed, with Review changes'() {
    const { tab, feed } = newTab();
    feed({ t: 's', events: [], state: { alive: true, busy: false } });
    feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [
      { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/home/esi/p/web/app.ts', old_string: 'a', new_string: 'b' } },
      { type: 'tool_use', id: 't2', name: 'Write', input: { file_path: '/home/esi/p/README.md', content: 'x' } },
      { type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: '/home/esi/p/web/app.ts', old_string: 'b', new_string: 'c' } },
      { type: 'tool_use', id: 't4', name: 'Read', input: { file_path: '/home/esi/p/x.go' } }] } } });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'done' } });
    assert.strictEqual(tab.floatResult.summary, 'done');
    assert.strictEqual(tab.floatChanges.files.length, 2);
    const line = byClass(tab.msgs, 'turn-files')[0];
    assert.ok(line, 'a line after the turn');
    assert.match(line.textContent, /2 files changed:app\.tsREADME\.md/);
    let opened = null;
    const old = global.SW.openSession;
    global.SW.openSession = (spec) => { opened = spec; return Promise.resolve(null); };
    line.querySelector('button').click();
    global.SW.openSession = old;
    assert.deepStrictEqual(opened, { kind: 'changes', project: 'p', focus: ['/home/esi/p/web/app.ts', '/home/esi/p/README.md'] });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'again' } });
    assert.strictEqual(byClass(tab.msgs, 'turn-files').length, 1, 'only for turns that changed files');
  },

  'Persian question cards are right-to-left'() {
    const { tab, feed } = newTab();
    feed({ t: 'e', e: { type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion',
      input: { questions: [{ question: 'کدام؟', options: [{ label: 'اول' }] }] } } } });
    assert.strictEqual(byClass(tab.msgs, 'q-block')[0].getAttribute('dir'), 'auto');
    assert.strictEqual(byClass(tab.msgs, 'q-opt')[0].getAttribute('dir'), 'auto');
  },

  'your message shows at once and the echo does not duplicate it'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 's', state: { alive: true }, events: [] });
    tab.ta.value = 'سلام، یک تست';
    tab.submit();
    assert.deepStrictEqual(ws.sent[ws.sent.length - 1].content, [{ type: 'text', text: 'سلام، یک تست' }]);
    let bubbles = byClass(tab.msgs, 'umsg');
    assert.strictEqual(bubbles.length, 1);
    assert.ok(bubbles[0].classList.contains('pending'));
    assert.strictEqual(tab.stText.textContent, 'sending…');
    feed({ t: 'e', e: { type: 'user', isReplay: true, parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'سلام، یک تست' }] } } });
    bubbles = byClass(tab.msgs, 'umsg');
    assert.strictEqual(bubbles.length, 1, 'echo merged into the bubble');
    assert.ok(!bubbles[0].classList.contains('pending'));
  },

  async 'text is typed out live, then becomes markdown in place'() {
    global.SWChat.instant = false;
    try {
      const { tab, feed } = newTab();
      const se = (event) => feed({ t: 'e', e: { type: 'stream_event', event, parent_tool_use_id: null } });
      se({ type: 'message_start', message: { id: 'm9' } });
      se({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } });
      const th = byClass(tab.msgs, 'thinking')[0];
      assert.strictEqual(th.open, true, 'thinking is open while it streams');
      feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm9', content: [{ type: 'thinking', thinking: 'hmm' }] } } });
      se({ type: 'content_block_start', index: 1, content_block: { type: 'text' } });
      const long = 'یک جملهٔ نسبتاً طولانی برای دیدن تایپ زنده. '.repeat(6);
      se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: long } });
      const live = byClass(tab.msgs, 'live-text')[0];
      assert.ok(live.textContent.length < long.length, 'not all at once');
      feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm9', content: [{ type: 'text', text: long }] } } });
      assert.strictEqual(byClass(tab.msgs, 'md').length, 0, 'final waits until typing is done');
      await new Promise((r) => setTimeout(r, 600));
      assert.strictEqual(byClass(tab.msgs, 'live-text').length, 0);
      assert.strictEqual(byClass(tab.msgs, 'md').length, 1);
      const g = byClass(tab.msgs, 'amsg')[0];
      assert.ok(g.children[0].classList.contains('thinking') && g.children[1].classList.contains('md'), 'order kept');
    } finally { global.SWChat.instant = true; }
  },

  'a broken stored event does not break echo matching or the status'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    // snapshot with a corrupt event in the middle (content block is null)
    feed({ t: 's', state: { alive: true, busy: false }, events: [
      { type: 'user', message: { content: [{ type: 'text', text: 'قبلی' }] } },
      { type: 'user', message: { content: [null] } },
      { type: 'result', subtype: 'success', result: 'ok' }] });
    assert.strictEqual(tab.replaying, false, 'not stuck in replay');
    tab.ta.value = 'چطوی';
    tab.submit();
    // the echo may differ slightly (e.g. normalised text) — it is matched by order
    feed({ t: 'e', e: { type: 'user', isReplay: true, parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'چطوی ' }] } } });
    const bubbles = byClass(tab.msgs, 'umsg').map((b) => b.textContent);
    assert.deepStrictEqual(bubbles, ['قبلی', 'چطوی']);
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'خوبم' } });
    assert.strictEqual(tab.stText.textContent, 'ready');
    assert.strictEqual(tab.turnStart, 0, 'timer stopped');
  },

  'images in messages are shown and open large on click'() {
    const { tab, feed } = newTab();
    feed({ t: 'e', e: { type: 'user', parent_tool_use_id: null, message: { content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }, { type: 'text', text: 'این چیه؟' }] } } });
    const img = byClass(tab.msgs, 'uthumbs')[0].querySelector('img');
    img.click();
    assert.strictEqual(global.viewed, 'data:image/png;base64,iVBORw0KGgo=');
    tab.attachments = [{ type: 'image/png', data: 'AAA=', url: 'data:image/png;base64,AAA=' }];
    tab.renderAttach();
    tab.attachEl.querySelector('img').click();
    assert.strictEqual(global.viewed, 'data:image/png;base64,AAA=');
  },

  async 'long chats load the last page first and earlier pages on scroll-up'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    const msg = (i) => [{ type: 'user', message: { content: [{ type: 'text', text: 'q' + i }] } },
      { type: 'assistant', message: { id: 'm' + i, content: [{ type: 'text', text: 'a' + i }] } }];
    let entries = [];
    for (let i = 80; i < 100; i++) entries = entries.concat(msg(i));
    feed({ t: 's', state: { alive: true }, events: [{ type: '_history', entries, start: 160, total: 200 }] });
    assert.strictEqual(byClass(tab.msgs, 'umsg').length, 20);
    assert.match(tab.topEl.textContent, /scroll up/);
    let older = [];
    for (let i = 60; i < 80; i++) older = older.concat(msg(i));
    const asked = [];
    global.apiImpl = (method, path) => { asked.push(path); return Promise.resolve({ total: 200, start: 120, entries: older }); };
    // the browser scrolling by itself (the chat put back into the page) loads nothing
    tab.scroller.scrollTop = 0;
    tab.scroller.dispatch('scroll');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(asked, []);
    // the user scrolling up does
    tab.scroller.dispatch('wheel', { deltaY: -100 });
    tab.scroller.scrollTop = 0;
    tab.scroller.dispatch('scroll');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(asked, ['chat-history/c1?before=160']);
    const texts = byClass(tab.msgs, 'umsg').map((b) => b.textContent);
    assert.strictEqual(texts.length, 40);
    assert.strictEqual(texts[0], 'q60', 'older messages are added above');
    assert.strictEqual(texts[20], 'q80');
    assert.strictEqual(tab.histStart, 120);
    global.apiImpl = () => Promise.resolve({});
  },

  'switching tabs or a layout change never jumps to the first message'() {
    const { tab, feed } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    const sc = tab.scroller;
    sc.scrollHeight = 5000; sc.clientHeight = 500; sc.scrollTop = 4500;
    assert.strictEqual(tab.stick, true);
    // the browser resets the scroll when the chat is put back into the page
    sc.scrollTop = 0;
    sc.dispatch('scroll');
    assert.strictEqual(sc.scrollTop, 5000, 'pinned to the end again');
    assert.strictEqual(tab.stick, true);
    // the user scrolls up to read: that place is kept over a reset, and after switching back
    sc.dispatch('wheel', { deltaY: -300 });
    sc.scrollTop = 2000;
    sc.dispatch('scroll');
    assert.strictEqual(tab.stick, false);
    tab.userScrollAt = 0;
    sc.scrollTop = 0;
    sc.dispatch('scroll');
    assert.strictEqual(sc.scrollTop, 2000);
    sc.scrollTop = 0;
    tab.ensureOpen();
    assert.strictEqual(sc.scrollTop, 2000);
    // back to the end with the ↓ button; switching tabs keeps it at the end
    tab.jumpBtn.click();
    assert.strictEqual(tab.stick, true);
    sc.scrollTop = 0;
    tab.ensureOpen();
    assert.strictEqual(sc.scrollTop, 5000);
  },

  'the message box hides after 3 seconds away and is back at once'() {
    const { tab } = newTab();
    const S = global.SW.S;
    S.active = tab;
    document.hasFocus = () => true;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'));
    // another tab is active: nothing yet, then hidden after 3 s
    S.active = { other: true };
    document.activeElement = null;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'), 'not at once');
    tab.awaySince = Date.now() - 3100;
    tab.updateAway();
    assert.ok(tab.pane.classList.contains('away'));
    // the mouse over the chat: back at once
    tab.pane.dispatch('mouseenter');
    assert.ok(!tab.pane.classList.contains('away'));
    tab.pane.dispatch('mouseleave');
    tab.awaySince = Date.now() - 3100;
    tab.updateAway();
    assert.ok(tab.pane.classList.contains('away'));
    // the window in the background hides the active chat's box too
    S.active = tab;
    document.hasFocus = () => false;
    tab.awaySince = Date.now() - 3100;
    tab.updateAway();
    assert.ok(tab.pane.classList.contains('away'));
    // coming back to the tab (activate → ensureOpen) shows it
    document.hasFocus = () => true;
    tab.ensureOpen();
    assert.ok(!tab.pane.classList.contains('away'));
    // typing in it keeps it, whatever is active
    S.active = { other: true };
    tab.ta.focus();
    tab.awaySince = Date.now() - 9000;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'));
    // tablet (touch): only the active chat keeps its box — a tap leaves "hover" on, it must not count
    document.activeElement = null;
    tab.touch = true;
    tab.hover = true;
    tab.awaySince = Date.now() - 9000;
    tab.updateAway();
    assert.ok(tab.pane.classList.contains('away'), 'inactive chat on a tablet: hidden');
    S.active = tab;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'), 'the active chat on a tablet: shown');
    // phone (one section): never hidden
    S.active = { other: true };
    document.body.classList.add('compact');
    tab.awaySince = Date.now() - 9000;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'));
    document.body.classList.remove('compact');
    // the "Keep the message box shown" setting: never hidden, and an away box comes back
    tab.touch = false;
    tab.hover = false;
    tab.awaySince = Date.now() - 9000;
    tab.updateAway();
    assert.ok(tab.pane.classList.contains('away'));
    S.settings.keepComposer = true;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'), 'kept by the setting');
    tab.awaySince = Date.now() - 9000;
    tab.updateAway();
    assert.ok(!tab.pane.classList.contains('away'));
    delete S.settings.keepComposer;
    delete document.hasFocus;
  },

  'finished elsewhere: a steady dot, not blinking; asking: blinks until answered; in view: nothing'() {
    const { tab, feed } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    const S = global.SW.S;
    document.hasFocus = () => true;
    const result = { type: 'result', subtype: 'success', duration_ms: 1000 };
    // you look at another tab: finishing leaves a steady mark, never the blinking one
    S.active = { other: true };
    tab.group = { active: { other: true } };
    feed({ t: 'e', e: { type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } } });
    assert.ok(tab.el.classList.contains('busy'));
    feed({ t: 'e', e: result });
    assert.ok(!tab.el.classList.contains('busy'));
    assert.ok(tab.el.classList.contains('done'));
    assert.ok(!tab.el.classList.contains('bell'), 'ready does not blink');
    // it works again: the mark goes
    feed({ t: 'e', e: { type: 'stream_event', event: { type: 'message_start', message: { id: 'm2' } } } });
    assert.ok(!tab.el.classList.contains('done'));
    // visible in its own section (not the focused one): nothing to mark
    tab.group = { active: tab };
    feed({ t: 'e', e: result });
    assert.ok(!tab.el.classList.contains('done') && !tab.el.classList.contains('bell'));
    // a permission question while you look elsewhere: blinks — answered: stops
    tab.group = { active: { other: true } };
    feed({ t: 'e', e: { type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } } });
    assert.ok(tab.el.classList.contains('bell'));
    feed({ t: 'e', e: { type: '_perm_done', request_id: 'r1', allow: true } });
    assert.ok(!tab.el.classList.contains('bell'), 'answered: no more blinking');
    // switching to the tab clears the steady mark
    feed({ t: 'e', e: result });
    assert.ok(tab.el.classList.contains('done'));
    tab.ensureOpen();
    assert.ok(!tab.el.classList.contains('done'));
    delete document.hasFocus;
    S.active = tab;
  },

  async 'typing ~/ or /home/… lists the server folder, like @ for the project'() {
    const { tab, feed } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    const asked = [];
    global.apiImpl = (method, path) => {
      asked.push(path);
      const dir = decodeURIComponent(path.split('path=')[1].split('&')[0]);
      const listing = { '~/': [{ name: 'projects', dir: true }, { name: 'notes.md', dir: false }, { name: '.ssh', dir: true }],
        '~/projects/': [{ name: 'shop', dir: true }, { name: 'todo.txt', dir: false }],
        '/home/': [{ name: 'esi', dir: true }] }[dir];
      return listing ? Promise.resolve({ entries: listing, home: '/home/esi' }) : Promise.reject(new Error('No such file or directory'));
    };
    const type = async (text) => {
      tab.ta.value = text; tab.ta.selectionStart = tab.ta.selectionEnd = text.length;
      tab.ta.focus(); tab.slashPopup(); await new Promise((r) => setTimeout(r, 5));
    };
    const shown = () => tab.slashEl.classList.contains('hidden') ? [] : byClass(tab.slashEl, 'sl').map((e) => e.textContent.replace(/^[📁📄]/u, ''));
    await type('look at ~/');
    assert.deepStrictEqual(shown(), ['projects/', 'notes.md'], 'dot files only when asked for');
    assert.match(asked[0], /^server-ls\?path=~%2F&project=p$/);
    // a folder: goes in and keeps listing
    tab.pickSlash(0); await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(tab.ta.value, 'look at ~/projects/');
    assert.deepStrictEqual(shown(), ['shop/', 'todo.txt']);
    // filter, then a file ends the path
    await type('look at ~/projects/to');
    assert.deepStrictEqual(shown(), ['todo.txt']);
    tab.pickSlash(0);
    assert.strictEqual(tab.ta.value, 'look at ~/projects/todo.txt ');
    assert.ok(tab.slashEl.classList.contains('hidden'));
    // the same folder again: no second request
    const n = asked.length;
    await type('and ~/pro');
    assert.strictEqual(asked.length, n);
    assert.deepStrictEqual(shown(), ['projects/']);
    await type('cat ~/.s');
    assert.deepStrictEqual(shown(), ['.ssh/']);
    // absolute paths too; at the start of a message only with a second "/" (else it is a command)
    await type('/home/');
    assert.deepStrictEqual(shown(), ['esi/']);
    await type('/hel');
    assert.ok(!shown().some((t) => /esi/.test(t)), 'a command, not a path');
    await type('x /nope/');
    assert.match(shown()[0], /No such file/);
    global.apiImpl = () => Promise.resolve({});
  },

  'an agent report or a skill text is folded into its card, never shown as if the user wrote it'() {
    const { tab, feed, ws } = newTab();
    feed({ t: 's', state: { alive: true }, events: [] });
    // a message of the user is waiting to be picked up (queued) — a report must not take its place
    ws.onopen && ws.onopen();
    tab.ta.value = 'my question'; tab.submit();
    const bubbles = () => byClass(tab.msgs, 'umsg').map((b) => b.textContent);
    // Agent started in the background
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'a1', content: [{ type: 'tool_use', id: 'toolu_A', name: 'Agent', input: { description: 'Review Task 2', subagent_type: 'general-purpose' } }] } } });
    feed({ t: 'e', e: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_A', content: 'Async agent launched successfully. agentId: a34d12aeca56395c2 (internal ID)' }] } } });
    // its report comes back as a synthetic "user" message (the real shape)
    feed({ t: 'e', e: { type: 'user', isReplay: true, isSynthetic: true, parent_tool_use_id: null,
      origin: { kind: 'peer', from: 'a34d12aeca56395c2', name: 'general-purpose' },
      message: { role: 'user', content: 'Another Claude session sent a message: <agent-message from="a34d12aeca56395c2">\n[Subagent hand-back] The text below is the final report. The report follows:\n  ### Spec Compliance\n\n  - ✅ Spec compliant.\n</agent-message>' } } });
    assert.deepStrictEqual(bubbles(), ['my question'], 'the report is not a user message');
    const card = tab.cards.toolu_A;
    const rep = card._res.querySelectorAll('.fold');
    assert.strictEqual(rep.length, 1);
    assert.strictEqual(rep[0].querySelector('summary').textContent, 'report');
    assert.match(rep[0].textContent, /Spec Compliance/);
    assert.doesNotMatch(rep[0].textContent, /Subagent hand-back/);
    assert.ok(!card.classList.contains('open'), 'folded until clicked');
    // the queued message is still waiting for its echo
    assert.ok(byClass(tab.msgs, 'umsg')[0].classList.contains('pending') || byClass(tab.msgs, 'umsg')[0].classList.contains('queued'));
    // a skill: its instructions go into the Skill card
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'a2', content: [{ type: 'tool_use', id: 'toolu_S', name: 'Skill', input: { skill: 'subagent-driven-development' } }] } } });
    feed({ t: 'e', e: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_S', content: 'Launching skill: subagent-driven-development' }] } } });
    feed({ t: 'e', e: { type: 'user', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /home/u/.claude/skills/x\n\n# Subagent-Driven Development\n\nExecute plan…' }] } } });
    assert.deepStrictEqual(bubbles(), ['my question']);
    const sk = tab.cards.toolu_S._res.querySelectorAll('.fold');
    assert.strictEqual(sk.length, 1);
    assert.strictEqual(sk[0].querySelector('summary').textContent, 'skill instructions');
    // a report without its card (e.g. after a reload): its own folded card
    feed({ t: 'e', e: { type: 'user', isSynthetic: true, origin: { kind: 'peer', from: 'zzz', name: 'reviewer' },
      message: { content: '<agent-message from="zzz">done</agent-message>' } } });
    const own = byClass(tab.msgs, 'synthetic').pop();
    assert.match(own.textContent, /Agent.*report · reviewer/);
    assert.deepStrictEqual(bubbles(), ['my question']);
    // what the user really types is still a bubble
    feed({ t: 'e', e: { type: 'user', message: { content: [{ type: 'text', text: 'my question' }] } } });
    feed({ t: 'e', e: { type: 'user', message: { content: [{ type: 'text', text: 'typed in the TUI' }] } } });
    assert.deepStrictEqual(bubbles(), ['my question', 'typed in the TUI']);
  },

  'the "resumed" line is a thin line, not the History list box (class clash)'() {
    const { tab, feed } = newTab();
    feed({ t: 's', state: { alive: true }, events: [{ type: '_history', start: 0, total: 1, entries: [{ type: 'user', message: { content: 'hi' } }] }] });
    const lines = byClass(tab.msgs, 'sysline');
    assert.ok(lines.some((l) => l.textContent === '— resumed —'));
    lines.forEach((l) => assert.ok(!l.classList.contains('hist'), 'never the class of the History dialog list'));
    const css = fs.readFileSync(path.join(ROOT, 'gui/static/app.css'), 'utf8');
    assert.ok(/\.hist\s*\{[^}]*min-height/.test(css), 'that class is the big History list');
  },

  'reopened while Claude works: "reconnecting", then "working" — never a dead-looking "ready"'() {
    const { tab, feed, ws } = newTab();
    ws.onopen && ws.onopen();
    feed({ t: 's', state: { alive: true, busy: false, linking: true }, events: [] });
    assert.match(tab.stText.textContent, /reconnecting to Claude on the server/);
    assert.notStrictEqual(tab.stText.textContent, 'ready');
    // the relay answers: Claude is in the middle of work
    feed({ t: 'link', linking: false, busy: true });
    feed({ t: 'e', e: { type: '_reattached', busy: true } });
    assert.ok(tab.busy);
    assert.ok(tab.el.classList.contains('busy'), 'the tab shows it works');
    assert.match(tab.stText.textContent, /working… \(picked up again\)/);
    assert.ok(byClass(tab.msgs, 'sysline').some((l) => /kept working on the server; following it again/.test(l.textContent)));
    // another tab: Claude was idle → plain "ready"
    const b = newTab();
    b.ws.onopen && b.ws.onopen();
    b.feed({ t: 's', state: { alive: true, busy: false, linking: true }, events: [] });
    b.feed({ t: 'link', linking: false, busy: false });
    assert.strictEqual(b.tab.stText.textContent, 'ready');
    assert.ok(!b.tab.busy);
  },

  'Local only starter waits for relay and Codex in either order'() {
    const old = global.SW.project;
    global.SW.project = () => ({ localOnly: true, starter: 'Start here' });
    try {
      for (const order of ['link-first', 'init-first', 'busy', 'draft']) {
        const { tab, feed } = newTab();
        tab.codex = true;
        tab.setupState = 'checking';
        const init = { t: 'e', e: { type: '_init', info: {} } };
        feed({ t: 's', state: { alive: true, newChat: true, linking: true }, events: [] });
        if (order !== 'link-first') feed(init);
        assert.strictEqual(tab.ta.value, '');
        if (order === 'draft') tab.ta.value = 'mine';
        feed({ t: 'link', busy: order === 'busy' });
        if (order === 'link-first') {
          assert.strictEqual(tab.ta.value, '');
          feed(init);
        }
        assert.strictEqual(tab.ta.value, order === 'busy' ? '' : order === 'draft' ? 'mine' : 'Start here\n\n');
      }
    } finally { global.SW.project = old; }
  },
  'a project starter message fills the box of every new chat, not a continued one'() {
    const old = global.SW.project;
    global.SW.project = () => ({ remote: '/home/esi/p', starter: 'Read memory/README.md first. پاسخ فارسی.' });
    const { tab, feed } = newTab();
    const pending = newTab();
    pending.tab.ta.value = 'draft';
    pending.tab.submit();
    assert.strictEqual(pending.tab.ta.value, 'draft');
    pending.tab.ta.value = '';
    pending.feed({ t: 's', state: { alive: true }, events: [] });
    assert.strictEqual(pending.tab.ta.value, '');
    pending.feed({ t: 's', state: { alive: true, newChat: true }, events: [] });
    assert.strictEqual(pending.tab.ta.value, '');
    feed({ t: 's', state: { alive: true, newChat: true }, events: [] });
    assert.strictEqual(tab.ta.value, 'Read memory/README.md first. پاسخ فارسی.\n\n');
    assert.strictEqual(tab.ta.selectionStart, tab.ta.value.length, 'you type your request after it');
    // what you wrote is never replaced
    tab.ta.value = 'my own text';
    feed({ t: 's', state: { alive: true }, events: [] });
    assert.strictEqual(tab.ta.value, 'my own text');
    // a continued conversation: nothing
    const b = newTab();
    b.tab.info.spec.resume = '11111111-2222-3333-4444-555555555555';
    b.feed({ t: 's', state: { alive: true }, events: [{ type: '_history', start: 0, total: 1, entries: [{ type: 'user', message: { content: 'old' } }] }] });
    assert.strictEqual(b.tab.ta.value, '');
    // "new" conversation in that tab: the box starts with it again
    b.feed({ t: 'clear' });
    assert.match(b.tab.ta.value, /^Read memory\/README\.md first/);
    // no starter: nothing
    global.SW.project = () => ({ remote: '/home/esi/p', starter: '' });
    const c = newTab();
    c.feed({ t: 's', state: { alive: true }, events: [] });
    assert.strictEqual(c.tab.ta.value, '');
    global.SW.project = old;
  },

  async 'stuck chat: after a minute without a sign of life, Interrupt and Restart Claude are offered'() {
    const { tab, feed, ws } = newTab();
    ws.onopen && ws.onopen();
    feed({ t: 's', state: { alive: true, busy: false }, events: [] });
    tab.ta.value = 'چی شد'; tab.submit();
    tab.renderStatus();
    assert.ok(tab.stuckEl.classList.contains('hidden'), 'not at once');
    tab.lastEventAt = Date.now() - 70000;
    tab.renderStatus();
    assert.ok(!tab.stuckEl.classList.contains('hidden'));
    const [intr, restart] = tab.stuckEl.querySelectorAll('button');
    intr.click();
    assert.deepStrictEqual(ws.sent[ws.sent.length - 1], { t: 'interrupt' });
    const asked = [];
    global.apiImpl = (m, p) => { asked.push(p); return Promise.resolve({ id: 'c1', title: 'Claude · p', spec: { kind: 'chat', project: 'p' } }); };
    restart.click(); await new Promise((r) => setTimeout(r, 5));
    assert.ok(asked.includes('sessions/c1/restart'));
    assert.strictEqual(tab.echoes.length, 0, 'the queued messages are dropped');
    // a fresh event: Claude lives — the buttons go
    feed({ t: 'e', e: { type: 'stream_event', event: { type: 'message_start', message: { id: 'z' } } } });
    tab.renderStatus();
    assert.ok(tab.stuckEl.classList.contains('hidden'));
    global.apiImpl = () => Promise.resolve({});
  },

  'Codex plain Persian choices use the question card and send a new turn'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    tab.codex = true;
    tab.ta.value = 'draft';
    feed({ t: 'e', e: { type: 'result', result: 'کدام پوشه را تایید میکنی؟\n\n- همه\n- فقط چشمه\n- هیچکدام\n\nتوضیح' } });
    const card = byClass(tab.msgs, 'q-card')[0];
    byClass(card, 'q-opt')[1].click();
    assert.deepStrictEqual(ws.sent.pop(), { t: 'send', content: [{ type: 'text', text: 'فقط چشمه' }] });
    assert.strictEqual(tab.ta.value, 'draft');
    const count = ws.sent.length;
    byClass(card, 'q-opt')[0].click();
    assert.strictEqual(ws.sent.length, count);
    assert.strictEqual(tab.codexChoices('Changes:\n- A\n- B'), false);
  },
  'Codex live choices answer the active turn once'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    tab.codex = true;
    tab.setBusy(true);
    const text = 'کدام؟\n- اول\n- دوم';
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'live', content: [{ type: 'text', text }] } } });
    byClass(tab.msgs, 'q-opt')[1].click();
    assert.deepStrictEqual(ws.sent.pop(), { t: 'send', answer: true, content: [{ type: 'text', text: 'دوم' }] });
    feed({ t: 'e', e: { type: 'result', result: text } });
    assert.ok(!tab.perms['codex-text']);
  },
  'Codex preserves answers for identical question texts'() {
    const { tab, feed, ws } = newTab();
    tab.codex = true;
    const questions = ['local', 'remote'].map(id => ({ id, question: 'Where?', options: [{ label: 'A' }, { label: 'B' }] }));
    feed({ t: 'e', e: { type: 'control_request', request_id: 'pair', request: { subtype: 'can_use_tool',
      tool_name: 'AskUserQuestion', input: { questions } } } });
    const card = byClass(tab.msgs, 'q-card')[0];
    byClass(card, 'q-opt')[0].click();
    byClass(card, 'q-opt')[3].click();
    card.querySelector('.q-next').click();
    assert.deepStrictEqual(ws.sent.pop().input, { answers: { local: 'A', remote: 'B' }, byQuestionId: true });
  },
  'Codex can remove a queued message without stopping the turn'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    tab.codex = true;
    tab.applyInit({ projectRules: ['AGENTS.md'] });
    assert.deepStrictEqual(tab.projectRules, ['AGENTS.md']);
    feed({ t: 'e', e: { type: 'user', queueKey: 'key', message: { content: [{ type: 'text', text: 'later' }] } } });
    const row = byClass(tab.queueEl, 'steer-row')[0];
    row.controls.edit.click();
    row.querySelector('textarea').value = 'edited';
    row.controls.edit.click();
    assert.deepStrictEqual(ws.sent.pop(), { t: 'edit_queued', key: 'key', text: 'edited' });
    feed({ t: 'e', e: { type: '_codex_queue', key: 'key', state: 'edited', text: 'edited' } });
    assert.strictEqual(row.controls.body.textContent, 'edited');
    row.lastChild.click();
    assert.deepStrictEqual(ws.sent.pop(), { t: 'drop_queued', key: 'key' });
    feed({ t: 'e', e: { type: '_codex_queue', key: 'key', state: 'removed' } });
    assert.strictEqual(byClass(tab.msgs, 'umsg').length, 0);
  },
  'Steer targets the selected queued Codex message and keeps rejected messages available'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    tab.codex = true;
    tab.codexState('ready');
    tab.setBusy(true);
    tab.ta.value = 'change course';
    tab.submit();
    feed({ t: 'e', e: { type: 'user', isReplay: true, queueKey: 'key', message: { content: [{ type: 'text', text: 'change course' }] } } });
    assert.strictEqual(byClass(tab.msgs, 'umsg').length, 0);
    const button = byClass(tab.queueEl, 'steer')[0];
    button.click();
    assert.deepStrictEqual(ws.sent.pop(), { t: 'steer', key: 'key' });
    assert.ok(button.disabled);
    feed({ t: 'e', e: { type: '_codex_queue', key: 'key', state: 'queued' } });
    assert.ok(!button.disabled);
    feed({ t: 'e', e: { type: '_codex_queue', key: 'key', state: 'steered' } });
    assert.match(tab.msgs.textContent, /Steered/);
    assert.strictEqual(byClass(tab.msgs, 'umsg').length, 1);
    assert.strictEqual(tab.steerRows.size, 0);
  },
  'a message sent while Claude works is queued, then picked up'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 's', state: { alive: true }, events: [] });
    tab.ta.value = 'first';
    tab.submit();
    feed({ t: 'e', e: { type: 'user', isReplay: true, parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'first' }] } } });
    feed({ t: 'e', e: { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm1' } } } });
    assert.strictEqual(tab.busy, true);
    tab.ta.value = 'also do this';
    tab.submit();
    const sent = ws.sent.filter((m) => m.t === 'send');
    assert.strictEqual(sent.length, 2, 'sent right away (Claude queues it)');
    const q2 = byClass(tab.msgs, 'umsg').pop();
    assert.ok(q2.classList.contains('queued'));
    assert.match(q2.textContent, /queued/);
    assert.match(tab.stExtra.textContent, /1 queued/);
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'done 1' } });
    assert.strictEqual(tab.stText.textContent, 'next: your queued message…');
    feed({ t: 'e', e: { type: 'user', isReplay: true, parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'also do this' }] } } });
    assert.ok(!q2.classList.contains('queued'));
    assert.ok(!/queued/.test(q2.textContent));
    assert.strictEqual(byClass(tab.msgs, 'umsg').length, 2, 'no duplicate bubbles');
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'done 2' } });
    assert.strictEqual(tab.stText.textContent, 'ready');
  },

  'running agents are listed with what they are doing'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [
      { type: 'tool_use', id: 'ag1', name: 'Task', input: { description: 'Find payment bug', subagent_type: 'Explore' } },
      { type: 'tool_use', id: 'ag2', name: 'Agent', input: { description: 'بررسی فرانت', subagent_type: 'general-purpose' } }] } } });
    assert.ok(!tab.agentsEl.classList.contains('hidden'));
    assert.strictEqual(byClass(tab.agentsEl, 'ag').length, 2);
    assert.match(tab.agentsEl.textContent, /2 agents working/);
    feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: 'ag1', message: { id: 's1', content: [{ type: 'tool_use', id: 'x', name: 'Grep', input: { pattern: 'refund' } }] } } });
    assert.match(byClass(tab.agentsEl, 'ag')[0].textContent, /Grep refund/);
    assert.match(byClass(tab.agentsEl, 'ag')[0].textContent, /1 steps/);
    feed({ t: 'e', e: { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'ag1', content: 'found it' }] } } });
    assert.strictEqual(byClass(tab.agentsEl, 'ag').length, 1);
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'ok' } });
    assert.ok(tab.agentsEl.classList.contains('hidden'), 'cleared when the turn ends');
  },

  'background agents stay listed after the turn until Claude says they are done'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 's', state: { alive: true }, events: [] });
    feed({ t: 'e', e: { type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [
      { type: 'tool_use', id: 'bg1', name: 'Agent', input: { description: 'Build invoice UI', subagent_type: 'general-purpose', run_in_background: true } }] } } });
    feed({ t: 'e', e: { type: 'system', subtype: 'task_started', task_id: 'a09', tool_use_id: 'bg1', description: 'Build invoice UI', task_type: 'local_agent', is_backgrounded: true } });
    feed({ t: 'e', e: { type: 'user', parent_tool_use_id: null, tool_use_result: { isAsync: true, status: 'async_launched' },
      message: { content: [{ type: 'tool_result', tool_use_id: 'bg1', content: [{ type: 'text', text: 'Async agent launched successfully.' }] }] } } });
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'ok' } });
    assert.strictEqual(byClass(tab.agentsEl, 'ag').length, 1, 'still working after the turn');
    assert.match(tab.agentsEl.textContent, /1 agent working/);
    feed({ t: 'e', e: { type: 'system', subtype: 'task_progress', task_id: 'a09', tool_use_id: 'bg1', last_tool_name: 'Edit',
      usage: { tool_uses: 7, duration_ms: 65000, total_tokens: 1 } } });
    assert.match(byClass(tab.agentsEl, 'ag')[0].textContent, /Edit/);
    assert.match(byClass(tab.agentsEl, 'ag')[0].textContent, /7 steps/);
    assert.match(tab.stExtra.textContent, /1 agent/);
    // background bash is not an agent
    feed({ t: 'e', e: { type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'sh1', task_type: 'local_bash', description: 'npm build' } });
    assert.strictEqual(byClass(tab.agentsEl, 'ag').length, 1);
    feed({ t: 'e', e: { type: 'system', subtype: 'task_notification', task_id: 'a09', tool_use_id: 'bg1', status: 'completed', summary: 'done' } });
    assert.ok(tab.agentsEl.classList.contains('hidden'), 'gone once it finished');
    // an agent started without its card (e.g. reconnected later) is listed too; Claude exiting ends it
    feed({ t: 'e', e: { type: 'system', subtype: 'task_progress', task_id: 'a10', tool_use_id: 'bg2', description: 'Write tests', usage: { tool_uses: 2 } } });
    assert.match(tab.agentsEl.textContent, /Write tests/);
    byClass(tab.agentsEl, 'ag')[0].onclick && byClass(tab.agentsEl, 'ag')[0].onclick();
    feed({ t: 'e', e: { type: '_exit', code: 0 } });
    assert.ok(tab.agentsEl.classList.contains('hidden'));
  },

  'narrow chat pane (tablet / laptop split) also gets the one chip'() {
    const { tab } = newTab();
    const el = tab.composerEl;
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 430 });
    tab.fitBar();
    assert.ok(el.classList.contains('cb-narrow'), 'narrow pane -> chip');
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 900 });
    tab.fitBar();
    assert.ok(!el.classList.contains('cb-narrow'), 'wide pane -> three selects');
    const css = fs.readFileSync(path.join(__dirname, '../../gui/static/app.css'), 'utf8');
    assert.match(css, /:is\(body\.compact, \.cb-narrow\) \.cb-opts \{ display: inline-flex/);
    assert.match(css, /:is\(body\.compact, \.cb-narrow\) \.cbar \.mini-sel \{ display: none/);
  },
  'phone: one chip for mode / model / effort, its menu changes them'() {
    const { tab, feed, ws } = newTab();
    ws.onopen();
    feed({ t: 's', events: [], state: { alive: true, busy: false, mode: 'auto', model: 'opus', effort: 'high' } });
    const chip = tab.optsBtn;
    assert.ok(tab.actionBtn.parentNode === chip.parentNode, 'chip and send share the bar');
    assert.match(chip.textContent, /auto.*Opus 5\.5.*high/);
    assert.match(chip.className, /m-auto/);
    let items = null;
    global.SW.showMenu = (x, y, it) => { items = it; };
    chip.click();
    assert.deepStrictEqual(items.filter((i) => i.header).map((i) => i.header), ['Mode', 'Model', 'Effort']);
    assert.ok(items.some((i) => i.label === '✓ high'), 'current choice ticked');
    items.find((i) => i.label && /Sonnet/.test(i.label)).action();
    assert.deepStrictEqual(ws.sent[ws.sent.length - 1], { t: 'model', model: 'sonnet' });
    assert.match(chip.textContent, /Sonnet/);
    items.find((i) => i.label && /plan$/.test(i.label)).action();
    assert.deepStrictEqual(ws.sent[ws.sent.length - 1], { t: 'mode', mode: 'plan' });
    feed({ t: 'e', e: { type: '_effort', effort: 'low' } });
    assert.match(chip.textContent, /low/);
    global.SW.showMenu = () => {};
  },

  'markdown: a code block inside a list item is a code block with copy, not text'() {
    const md = global.SWChat.markdown('- بعد این دستور را اجرا کنید:\n   ```bash\n   tax-api-service/build-release.sh --publish\n     indented\n   ```\n- بعدی\n\n1. یک\n\n   ```\n   ls -la\n   ```\n\nمتن');
    const blocks = md.querySelectorAll('.codeblock');
    assert.strictEqual(blocks.length, 2);
    assert.strictEqual(blocks[0].querySelector('code').textContent, 'tax-api-service/build-release.sh --publish\n  indented');
    assert.strictEqual(blocks[0].querySelector('.cb-copy').textContent, 'copy');
    assert.strictEqual(md.querySelectorAll('li')[0].querySelectorAll('.codeblock').length, 1, 'inside its list item');
    assert.strictEqual(md.querySelectorAll('li').length, 3, 'the list goes on after the code');
    assert.strictEqual(blocks[1].querySelector('code').textContent, 'ls -la');
    assert.ok(!/```/.test(md.textContent), 'no raw fences');
  },

  'dev server chip shows every port it serves'() {
    const self = { devsEl: document.createElement('div') };
    const x = { name: 'avahesab', state: 'running', cmd: 'up', url: 'https://localhost:6000/api/v1',
      urls: ['https://localhost:6000/api/v1', 'http://localhost:6001'] };
    global.SWChat.ChatTab.prototype.setDevServers.call(self, [x], { logs() {}, stop() {} });
    const a = [...self.devsEl.querySelectorAll('.pc-port')];
    assert.deepStrictEqual(a.map(e => e.textContent), [':6000 ↗', ':6001 ↗']);
    assert.strictEqual(a[1].getAttribute('href'), 'http://localhost:6001');
    global.SWChat.ChatTab.prototype.setDevServers.call(self, [{ name: 'old', state: 'running', cmd: 'x', url: 'http://localhost:4200' }], { logs() {}, stop() {} });
    assert.strictEqual(self.devsEl.querySelector('.pc-port').textContent, ':4200 ↗', 'an old app sends only url');
  },

  async 'a file named in the text: hover says where it is, a click opens it there at its line'() {
    const { tab, feed } = newTab();
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const api0 = global.apiImpl, open0 = global.SW.openSession, menu0 = global.SW.showMenu;
    const urls = [], opened = [];
    let menu = null, answer = () => [];
    global.apiImpl = (m, u) => {
      urls.push(decodeURIComponent(u));
      return Promise.resolve({ files: answer(decodeURIComponent(u)) });
    };
    global.SW.openSession = (spec) => Promise.resolve({ openAt: (p, l) => opened.push([spec.project, p, l]) });
    global.SW.showMenu = (x, y, items) => { menu = items; };
    const say = (id, text) => {
      feed({ t: 'e', e: { type: 'assistant', message: { id, content: [{ type: 'text', text }] } } });
      const all = byClass(tab.msgs, 'ic-file');
      return all[all.length - 1];
    };
    try {
      feed({ t: 's', state: { alive: true }, events: [] });
      feed({ t: 'e', e: { type: 'assistant', message: { id: 'r1', content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: '/home/esi/p/web/src/base-index.component.ts' } }] } } });
      // only the name: the file this chat has read
      answer = (u) => u === 'fs/p/locate?path=/home/esi/p/web/src/base-index.component.ts' ? ['web/src/base-index.component.ts'] : [];
      let el = say('m1', 'در `base-index.component.ts:42` :');
      el.dispatch('mouseenter'); await wait();
      assert.strictEqual(el.title, 'web/src/base-index.component.ts:42');
      const n = urls.length;
      el.dispatch('click'); await wait();
      assert.strictEqual(urls.length, n, 'found once, not asked again');
      assert.deepStrictEqual(opened.pop(), ['p', 'web/src/base-index.component.ts', 42]);
      // selecting a part of the name with the mouse is not a click
      const sel0 = window.getSelection;
      window.getSelection = () => 'base-index';
      el.dispatch('click'); await wait();
      window.getSelection = sel0;
      assert.strictEqual(opened.length, 0);
      // not used here: searched in the project; more than one → pick
      answer = (u) => u === 'fs/p/locate?path=main.go' ? ['a/main.go', 'b/main.go'] : [];
      el = say('m2', '`main.go`');
      el.dispatch('click', { clientX: 1, clientY: 1 }); await wait();
      assert.deepStrictEqual(menu.map((i) => i.label), ['a/main.go', 'b/main.go']);
      menu[1].action(); await wait();
      assert.deepStrictEqual(opened.pop(), ['p', 'b/main.go', 0]);
      // a full path in another project: the server's files
      answer = (u) => u === 'fs/~/locate?path=/home/esi/x@pc/y.py' ? ['x@pc/y.py'] : [];
      el = say('m3', '`/home/esi/x@pc/y.py#L7`');
      el.dispatch('click'); await wait();
      assert.deepStrictEqual(opened.pop(), [undefined, 'x@pc/y.py', 7]);
      // nowhere: no empty Files tab
      answer = () => [];
      el = say('m4', '`gone.ts`');
      el.dispatch('click'); await wait();
      assert.strictEqual(opened.length, 0);
      assert.match(toasts[toasts.length - 1], /File not found: gone\.ts/);
    } finally {
      global.apiImpl = api0; global.SW.openSession = open0; global.SW.showMenu = menu0;
    }
  },

  async 'text selected in the chat: a Copy button by the mouse; it copies and goes away'() {
    const { tab, feed } = newTab();
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const tips = () => byClass(document.body, 'copy-tip');
    const sel0 = window.getSelection, nav0 = Object.getOwnPropertyDescriptor(global, 'navigator');
    const iw0 = window.innerWidth;
    let text = 'some words', node = null;
    const copied = [];
    window.innerWidth = 1000;
    window.getSelection = () => ({ anchorNode: node, focusNode: node, toString: () => text });
    Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } } });
    const drag = async (extra) => {
      document.dispatch('pointerdown', { target: node });
      tab.pane.dispatch('pointerdown', { target: node });
      global.dispatchEvent(Object.assign({ type: 'pointerup', pointerType: 'mouse', button: 0, clientX: 300, clientY: 200 }, extra || {}));
      await wait();
    };
    try {
      feed({ t: 's', state: { alive: true }, events: [] });
      feed({ t: 'e', e: { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'some words here' }] } } });
      node = byClass(tab.msgs, 'md')[0];
      await drag();
      assert.strictEqual(tips().length, 1);
      assert.strictEqual(tips()[0].style.top, '160px');
      let kept = false;
      tips()[0].dispatch('mousedown', { preventDefault() { kept = true; } });
      assert.ok(kept, 'pressing it keeps the selection');
      tips()[0].click(); await wait();
      assert.deepStrictEqual(copied, ['some words']);
      assert.strictEqual(tips()[0].textContent, 'Copied');
      // selecting again: one button only; near the top it goes under the mouse
      await drag({ clientY: 10 });
      assert.strictEqual(tips().length, 1);
      assert.strictEqual(tips()[0].style.top, '28px');
      document.dispatch('keydown', { key: 'Control' });
      assert.strictEqual(tips().length, 1);
      text = ''; document.dispatch('selectionchange');
      assert.strictEqual(tips().length, 0, 'nothing selected any more');
      await drag();
      assert.strictEqual(tips().length, 0, 'a plain click shows nothing');
      text = 'x';
      await drag({ pointerType: 'touch' });
      await drag({ button: 2 });
      assert.strictEqual(tips().length, 0, 'not for a finger or the right button');
      node = document.body;
      tab.pane.dispatch('pointerdown', { target: tab.scroller });
      global.dispatchEvent({ type: 'pointerup', pointerType: 'mouse', button: 0, clientX: 5, clientY: 200 });
      await wait();
      assert.strictEqual(tips().length, 0, 'only text of the chat');
    } finally {
      window.getSelection = sel0; window.innerWidth = iw0;
      if (nav0) Object.defineProperty(global, 'navigator', nav0); else delete global.navigator;
    }
  },

  async 'token saving: context chip, long-chat offer once, handoff opens a new chat with the summary'() {
    const { tab, feed, ws } = newTab();
    const sent = [], calls = [];
    ws.readyState = 1; ws.send = (m) => sent.push(JSON.parse(m));
    global.apiImpl = (m, p) => { calls.push(m + ' ' + p); return Promise.resolve(tab.info); };
    feed({ t: 's', state: { alive: true }, events: [] });
    tab.conn = 'online';
    const u = { input_tokens: 5, cache_read_input_tokens: 130000, cache_creation_input_tokens: 0, output_tokens: 10 };
    feed({ t: 'e', e: { type: 'assistant', message: { id: 'a1', content: [{ type: 'text', text: 'hi' }], usage: u } } });
    assert.strictEqual(tab.ctxTok, 130015);
    assert.ok(tab.ctxEl.classList.contains('long'));
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'hi', duration_ms: 1000 } });
    assert.match(tab.msgs.textContent, /130\.0k context/);
    assert.strictEqual(byClass(tab.msgs, 'rl-fresh').length, 1);
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'hi', duration_ms: 1000 } });
    assert.strictEqual(byClass(tab.msgs, 'rl-fresh').length, 1, 'offered once');
    tab.ta.value = 'next: tests';
    tab.handoff();
    assert.match(sent[sent.length - 1].content[0].text, /handoff note/);
    feed({ t: 'e', e: { type: 'result', subtype: 'success', result: 'Goal: X. Left: Y.', duration_ms: 1000 } });
    assert.ok(calls.includes('POST sessions/c1/new-chat'));
    feed({ t: 'clear' });
    assert.match(tab.ta.value, /Goal: X\. Left: Y\./);
    assert.match(tab.ta.value, /next: tests/);
    assert.ok(!tab.ctxTok && tab.ctxEl.classList.contains('hidden'));
    tab.compact();
    assert.strictEqual(sent[sent.length - 1].content[0].text, '/compact');
    global.apiImpl = () => Promise.resolve({});
  },

  async 'reference chat: prompt blocks open new chats in the same project and are sent once connected'() {
    const wait = () => new Promise((r) => setTimeout(r, 0));
    const { tab } = newTab();
    tab.info.spec.project = 'shop';
    const md = global.SWChat.markdown('Two tasks:\n\n```\nLearn from edited drafts in crm_reply_event\n```\n\n```prompt\nSuggest a draft automatically from the data\n```\n\n```bash\nls -la /tmp/something/long\n```', tab);
    const runs = md.querySelectorAll('.cb-run');
    assert.strictEqual(runs.length, 2, 'no ▶ chat on a bash block');
    const all = byClass(md, 'cb-runall');
    assert.strictEqual(all.length, 1);
    assert.match(all[0].textContent, /Run all 2 in new chats/);
    assert.strictEqual(global.SWChat.markdown('```\nonly one block here, long enough\n```', tab).querySelectorAll('.cb-runall').length, 0);
    const open0 = global.SW.openSession, opened = [], kids = [];
    global.SW.openSession = (spec, opts) => {
      opened.push([spec, opts]);
      const k = newTab();
      const sent = [];
      k.ws.readyState = 1; k.ws.send = (m) => sent.push(JSON.parse(m));
      k.tab.conn = 'online';
      kids.push({ k, sent });
      return Promise.resolve(k.tab);
    };
    try {
      all[0].querySelector('button').click();
      await wait(); await wait(); await wait();
      assert.strictEqual(opened.length, 2);
      assert.ok(opened.every(([s, o]) => s.kind === 'chat' && s.project === 'shop' && o.background));
      assert.strictEqual(kids[0].sent.length, 0, 'not before the chat state came');
      kids[0].k.feed({ t: 's', state: { alive: false }, events: [] });
      assert.strictEqual(kids[0].sent[0].content[0].text, 'Learn from edited drafts in crm_reply_event');
      kids[0].k.feed({ t: 's', state: { alive: false }, events: [] });
      assert.strictEqual(kids[0].sent.filter((m) => m.t === 'send').length, 1, 'sent once');
      kids[1].k.feed({ t: 's', state: { alive: false }, events: [] });
      assert.strictEqual(kids[1].sent[0].content[0].text, 'Suggest a draft automatically from the data');
    } finally { global.SW.openSession = open0; }
  },

  'chat tree: start_chat in a live turn opens the child tab in the background, never again on replay'() {
    const { tab, feed } = newTab();
    tab.info.spec.project = 'shop';
    const open0 = global.SW.openSession, opened = [];
    global.SW.openSession = (spec, opts) => { opened.push([spec, opts]); return Promise.resolve(null); };
    const use = { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__chats__start_chat', input: { prompt: 'x' } }] } };
    const res = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'Chat 00112233445566ff started ("Learn drafts"); it opens… [sw-spawn:00112233445566ff]' }] }] } };
    try {
      feed({ t: 's', state: { alive: true }, events: [use, res] });
      assert.strictEqual(opened.length, 0, 'replayed: the tab was opened back then');
      feed({ t: 'e', e: Object.assign({}, use, { message: { id: 'm2', content: [Object.assign({}, use.message.content[0], { id: 'tu2' })] } }) });
      feed({ t: 'e', e: { type: 'user', message: { content: [Object.assign({}, res.message.content[0], { tool_use_id: 'tu2' })] } } });
      assert.strictEqual(opened.length, 1);
      const [spec, opts] = opened[0];
      assert.deepStrictEqual([spec.kind, spec.project, spec.relay, spec.spawn, spec.title], ['chat', 'shop', '00112233445566ff', true, '↳ Learn drafts']);
      assert.ok(opts.background);
    } finally { global.SW.openSession = open0; }
  },

  async 'chat tree: the tree menu lists every chat with state and cost; a click shows its tab or opens it'() {
    const wait = () => new Promise((r) => setTimeout(r, 0));
    const { tab } = newTab();
    tab.info.spec.project = 'shop';
    tab.info.spec.relay = 'aaaaaaaaaaaaaaaa';
    const api0 = global.apiImpl, menu0 = global.SW.showMenu, open0 = global.SW.openSession, act0 = global.SW.activate;
    let items = null, asked = '';
    const opened = [], shown = [];
    global.apiImpl = (m, u) => { asked = m + ' ' + u; return Promise.resolve({ cost: 1.5, budget: 10, nodes: [
      { key: 'aaaaaaaaaaaaaaaa', title: '', depth: 0, state: '', cost: 1 },
      { key: 'bbbbbbbbbbbbbbbb', title: 'Learn drafts', depth: 1, state: 'done', cost: 0.25, model: 'haiku' },
      { key: 'cccccccccccccccc', title: 'Tests', depth: 2, state: 'waiting for the user (a permission…)', cost: 0.25 }] }); };
    global.SW.showMenu = (x, y, it) => { items = it; };
    global.SW.openSession = (spec) => { opened.push(spec); return Promise.resolve(null); };
    global.SW.activate = (t) => shown.push(t);
    try {
      await tab.treeMenu(null); await wait();
      assert.strictEqual(asked, 'GET sessions/c1/tree');
      assert.strictEqual(items[0].label, 'Tree spent $1.50 of $10.00');
      assert.ok(items[1].disabled && /\(this chat\)/.test(items[1].label));
      assert.match(items[2].label, /^   ✓ Learn drafts · done · \$0\.25 · haiku$/);
      assert.match(items[3].label, /^      \? Tests · waiting for the user · \$0\.25$/);
      items[2].action();
      assert.deepStrictEqual(opened[0], { kind: 'chat', project: 'shop', relay: 'bbbbbbbbbbbbbbbb', title: '↳ Learn drafts' });
      const other = { isChat: true, info: { spec: { relay: 'cccccccccccccccc' } } };
      global.SW.S.tabs = (global.SW.S.tabs || []).concat([other]);
      items[3].action();
      assert.deepStrictEqual(shown, [other], 'already open: its tab is shown, not a second one');
      assert.ok(tab.treeEl.classList.contains('hidden'));
      tab.openSpawned('Chat bbbbbbbbbbbbbbbb started ("x") [sw-spawn:bbbbbbbbbbbbbbbb]');
      assert.ok(!tab.treeEl.classList.contains('hidden'), 'the ↳ tree chip shows once it started a chat');
    } finally {
      global.apiImpl = api0; global.SW.showMenu = menu0; global.SW.openSession = open0; global.SW.activate = act0;
      global.SW.S.tabs = global.SW.S.tabs.filter((t) => t.info.spec.relay !== 'cccccccccccccccc');
    }
  },

  async 'chat tree: a live list of started chats (count, state, cost) shows above the chat box, also after a resume'() {
    const wait = () => new Promise((r) => setTimeout(r, 0));
    const { tab } = newTab();
    tab.info.spec.relay = 'aaaaaaaaaaaaaaaa';
    const api0 = global.apiImpl, open0 = global.SW.openSession;
    let asked = 0;
    const opened = [];
    global.apiImpl = () => { asked++; return Promise.resolve({ cost: 0.75, budget: 10, nodes: [
      { key: 'aaaaaaaaaaaaaaaa', title: '', depth: 0, state: 'working', cost: 0.5 },
      { key: 'bbbbbbbbbbbbbbbb', title: 'Vector status', depth: 1, state: 'working', cost: 0.2, model: 'sonnet' },
      { key: 'cccccccccccccccc', title: 'Cache check', depth: 1, state: 'done', cost: 0.05, model: 'haiku', readAt: Date.now() / 1000 - 120 },
      { key: 'dddddddddddddddd', title: 'Rules cost', depth: 1, state: 'not opened (Simab Workspace was not open to start it)', cost: 0, model: 'opus' },
      { key: 'eeeeeeeeeeeeeeee', title: 'Perm', depth: 1, state: 'waiting for the user (a permission or a question in its tab)', cost: 0 }] }); };
    global.SW.openSession = (spec) => { opened.push(spec); return Promise.resolve(null); };
    try {
      assert.ok(tab.kidsEl.classList.contains('hidden'));
      tab.replaying = true;
      tab.cards.t1 = Object.assign(global.document.createElement('div'), { _name: 'mcp__chats__start_chat',
        _status: global.document.createElement('span'), _res: global.document.createElement('div') });
      try { tab.onEvent({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1',
        content: 'Chat bbbbbbbbbbbbbbbb started ("Vector status") [sw-spawn:bbbbbbbbbbbbbbbb]' }] } }); } catch (e) { /* card details */ }
      tab.replaying = false;
      assert.strictEqual(opened.length, 0, 'a replayed start_chat does not open its tab again');
      assert.ok(!tab.treeEl.classList.contains('hidden'), 'but the ↳ tree chip shows');
      const kid = { isChat: true, info: { spec: { relay: 'bbbbbbbbbbbbbbbb' } } }, nested = [];
      global.SW.S.tabs = (global.SW.S.tabs || []).concat([kid]);
      global.SW.nestTab = (c, p) => { nested.push([c, p]); c.nestParent = p; };
      await tab.refreshKids(); await wait();
      assert.ok(asked >= 1);
      assert.ok(tab.el.classList.contains('busy'), 'my chats still work: my tab keeps blinking');
      tab.setBusy(false);
      assert.ok(tab.el.classList.contains('busy'), 'even after my own turn ended');
      assert.deepStrictEqual(nested, [[kid, tab]], 'an open tab of my chat moves inside me (no tab of its own)');
      global.SW.S.tabs = global.SW.S.tabs.filter((t) => t !== kid);
      assert.ok(!tab.kidsEl.classList.contains('hidden'));
      const txt = tab.kidsEl.textContent;
      assert.match(txt, /4 chats · 1 working · 1 need you · 1 not started · 1 done · \$0\.75 of \$10\.00/);
      const rows = tab.kidsEl.querySelectorAll('.kid');
      assert.ok(rows[0].classList.contains('working') && /working/.test(rows[0].textContent));
      assert.match(rows[1].textContent, /done.*report read 2m ago/);
      assert.ok(rows[2].classList.contains('idle') && /not started.*click to start it/.test(rows[2].textContent));
      assert.ok(rows[3].classList.contains('need') && /needs you/.test(rows[3].textContent));
      rows[2].click();
      assert.strictEqual(opened.pop().spawn, true, 'a chat never started is opened as a spawn: its prompt gets sent');
      assert.match(txt, /Vector status/); assert.match(txt, /Cache check/); assert.match(txt, /\$0\.05/);
      assert.ok(!/top chat/.test(txt), 'this chat itself is not listed');
      tab.kidsEl.querySelectorAll('.kid')[1].click();
      assert.strictEqual(opened[0].relay, 'cccccccccccccccc'); assert.strictEqual(opened[0].title, '↳ Cache check');
    } finally {
      clearTimeout(tab.kidsTimer); tab.closed = true; delete global.SW.nestTab;
      global.apiImpl = api0; global.SW.openSession = open0;
    }
  },

  async 'chat tree: planned steps are listed (not clickable) and the status line names the chats it waits for'() {
    const wait = () => new Promise((r) => setTimeout(r, 0));
    const { tab } = newTab();
    tab.info.spec.relay = 'aaaaaaaaaaaaaaaa';
    const api0 = global.apiImpl, open0 = global.SW.openSession;
    const opened = [];
    global.apiImpl = () => Promise.resolve({ cost: 1, budget: 0, nodes: [
      { key: 'aaaaaaaaaaaaaaaa', title: '', depth: 0, state: '', cost: 0.5 },
      { key: 'bbbbbbbbbbbbbbbb', title: 'Step 1', depth: 1, state: 'working', cost: 0.5, model: 'opus' },
      { key: 'plan:aaaaaaaaaaaaaaaa:0', title: 'Step 2', depth: 1, state: 'planned', after: 'Step 1', cost: 0 },
      { key: 'plan:aaaaaaaaaaaaaaaa:1', title: 'Step 3', depth: 1, state: 'planned', after: 'Step 2', cost: 0 }] });
    global.SW.openSession = (spec) => { opened.push(spec); return Promise.resolve(null); };
    try {
      tab.onEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'mcp__chats__wait_chats', input: { ids: [] } }] } });
      await tab.refreshKids(); await wait();
      assert.match(tab.kidsEl.textContent, /1 of 3 chats started · 1 working · 2 planned/);
      const rows = tab.kidsEl.querySelectorAll('.kid');
      assert.ok(rows[1].classList.contains('next') && /planned.*starts after “Step 1”/.test(rows[1].textContent));
      rows[1].click();
      assert.strictEqual(opened.length, 0, 'a planned step has nothing to open');
      assert.strictEqual(tab.phaseText, 'waiting for 1 chat: Step 1');
      tab.onEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 's1', name: 'mcp__chats__start_chat', input: { title: 'Step 2', prompt: 'x' } }] } });
      assert.strictEqual(tab.phaseText, 'starting a chat: Step 2');
    } finally {
      clearTimeout(tab.kidsTimer); tab.closed = true;
      global.apiImpl = api0; global.SW.openSession = open0;
    }
  },

  async 'chat tree: chats that finished after my turn ended are read: one message, once, only when idle'() {
    const wait = () => new Promise((r) => setTimeout(r, 0));
    const { tab } = newTab();
    tab.info.spec.relay = 'aaaaaaaaaaaaaaaa';
    tab.conn = 'online';
    const api0 = global.apiImpl, calls = [], sent = [];
    global.apiImpl = (m, u) => { calls.push(m + ' ' + u); return Promise.resolve({ wake: true, titles: ['Fix build'] }); };
    tab.sendText = (x) => { sent.push(x); return true; };
    const tree = { nodes: [{ key: 'aaaaaaaaaaaaaaaa', depth: 0 },
      { key: 'bbbbbbbbbbbbbbbb', depth: 1, state: 'done', readAt: 0 },
      { key: 'cccccccccccccccc', depth: 1, state: 'done', readAt: 5 }] };
    try {
      tab.busy = true;
      await tab.wakeForKids(tree); await wait();
      assert.strictEqual(calls.length, 0, 'busy (maybe inside wait_chats): nothing');
      tab.busy = false;
      await tab.wakeForKids(tree); await wait();
      assert.deepStrictEqual(calls, ['POST sessions/c1/tree-wake']);
      assert.strictEqual(sent.length, 1);
      assert.match(sent[0], /“Fix build”.*chat_answer/);
      await tab.wakeForKids(tree); await wait();
      assert.strictEqual(calls.length, 1, 'the same chats: not asked again');
    } finally { global.apiImpl = api0; }
  },

  async 'token saving: rules go into CLAUDE.md once, a new file when missing, never over a read error'() {
    const wait = () => new Promise((r) => setTimeout(r, 0));
    const { tab } = newTab();
    const writes = [];
    let read;
    global.apiImpl = (m, p, b) => m === 'GET' ? read() : (writes.push(b), Promise.resolve({}));
    read = () => Promise.reject(new Error('not a file'));
    tab.leanRules(); await wait();
    assert.strictEqual(writes.length, 1);
    assert.ok(writes[0].force && writes[0].text === global.SW.LEAN_RULES);
    read = () => Promise.resolve({ text: '# P\n', mtime: 7 });
    tab.leanRules(); await wait();
    assert.strictEqual(writes[1].text, '# P\n\n' + global.SW.LEAN_RULES);
    assert.ok(!writes[1].force && writes[1].mtime === 7);
    read = () => Promise.resolve({ text: writes[1].text, mtime: 8 });
    tab.leanRules(); await wait();
    assert.strictEqual(writes.length, 2, 'already there');
    read = () => Promise.reject(new Error('connection lost'));
    const quiet = () => {}; process.on('unhandledRejection', quiet);
    tab.leanRules(); await wait();
    assert.strictEqual(writes.length, 2, 'no write after a real error');
    process.off('unhandledRejection', quiet);
    global.apiImpl = () => Promise.resolve({});
  },

  'markdown: code, lists, tables, links'() {
    const md = global.SWChat.markdown('# عنوان\n\nمتن `کد` و **پررنگ** https://x.dev\n\n- یک\n- دو\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```go\nfmt.Println(1)\n```');
    assert.strictEqual(md.querySelectorAll('h3').length, 1);
    assert.strictEqual(md.querySelectorAll('li').length, 2);
    assert.strictEqual(md.querySelectorAll('td').length, 2);
    assert.strictEqual(md.querySelectorAll('a').length, 1);
    assert.match(md.querySelector('.codeblock').textContent, /fmt\.Println/);
  }
};

(async () => {
let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
}
process.exit(failed ? 1 : 0);
})();

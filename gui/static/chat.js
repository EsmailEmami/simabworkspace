/* simabworkspace — Claude chat panel (like the Claude Code VS Code extension).
   Talks to ChatSession in server.py: Claude runs on the server in stream-json mode. */
'use strict';
(function () {
  var SW = window.SW;
  var h = SW.h, api = SW.api, toast = SW.toast, fail = SW.fail, S = SW.S, faNum = SW.faNum;

  var AWAY_MS = 3000;
  var STUCK_MS = 60000;          // offer Interrupt / Restart after this long without a sign of life          // hide the message box after this long away from the chat
  var MODES = [
    ['default', 'ask', 'Asks before editing files or running commands'],
    ['acceptEdits', 'auto-edit', 'Edits files without asking; still asks for commands'],
    ['plan', 'plan', 'Reads and plans only; changes nothing'],
    ['auto', 'auto', 'Does low-risk things itself, asks for the rest']
  ];
  // until Claude sends its own list: the current models (no vague "default")
  var MODELS = [['opus', 'Opus 5.5'], ['fable', 'Fable 5.2'], ['sonnet', 'Sonnet 5.5'], ['haiku', 'Haiku 5.5']];
  var EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  function modelLabel(sel, v) {
    var o = Array.prototype.filter.call(sel.options || [], function (x) { return x.value === v; })[0];
    return o ? o.textContent : v;
  }
  var TOOL_FA = {};   // tool names are shown as-is (Bash, Read, Edit…)

  // ------------------------------------------------------------------ markdown (DOM, no innerHTML)
  var _curChat = null;      // set by markdown(src, chat); used by inline() for file-ref links
  var FILE_RE = /^((?:~?\/|\.\/)?(?:[\w.@+()\[\]-]+\/)*[\w.@+()\[\]-]+\.(?:js|ts|jsx|tsx|py|html|css|json|md|sh|yaml|yml|go|rs|rb|java|cpp|c|h|vue|svelte|txt|sql|toml|scss|less|tf|kt|swift|cs|fs))(?:(?::|#L)(\d+)(?:[-:]L?\d+)?)?$/;

  // Where a path named in the text really is → [{ project, path }]. Claude often writes only the
  // file's name: first the files this chat has used, then a search in the project's folder.
  function locateRef(chat, path) {
    var proj = chat.info.spec.project || '';
    function ask(key, p) {
      return api('GET', 'fs/' + encodeURIComponent(key || '~') + '/locate?path=' + encodeURIComponent(p)).then(function (d) {
        return (d.files || []).map(function (f) { return { project: key, path: f }; });
      });
    }
    function full(p) {      // a full path can also be in another project: then the server's files
      return ask(proj, p).catch(function () { return []; }).then(function (r) { return r.length || !proj ? r : ask('', p); });
    }
    if (/^~?\//.test(path)) return full(path);
    var tail = '/' + path.replace(/^(\.\/)+/, '');
    var used = Object.keys(chat.usedFiles || {}).filter(function (f) { return f.slice(-tail.length) === tail; }).slice(-5);
    return Promise.all(used.map(function (f) { return full(f).catch(function () { return []; }); })).then(function (rs) {
      var hits = [].concat.apply([], rs);
      return hits.length ? hits : ask(proj, path);
    });
  }

  function fileRef(el, chat, m) {
    var path = m[1], line = parseInt(m[2], 10) || 0, at = line ? ':' + line : '', job = null;
    function find() {
      if (!job) {
        job = locateRef(chat, path).then(function (hits) {
          el.title = hits.length ? hits.map(function (x) { return x.path + at; }).join('\n') : 'File not found: ' + path;
          if (!hits.length) job = null;            // it may be made later
          return hits;
        }, function (e) { job = null; throw e; });
      }
      return job;
    }
    function open(hit) {
      return SW.openSession({ kind: 'files', project: hit.project || undefined, title: hit.project ? undefined : 'Files · server' })
        .then(function (t) { if (t && t.openAt) return t.openAt(hit.path, line); });
    }
    el.classList.add('ic-file');
    el.title = path + at;
    el.addEventListener('mouseenter', function () { find().catch(function () { /* a click says why */ }); });
    el.addEventListener('click', function (ev) {
      if (String(window.getSelection ? window.getSelection() : '')) return;      // the end of selecting text, not a click
      find().then(function (hits) {
        if (!hits.length) { toast('File not found: ' + path); return; }
        if (hits.length === 1) return open(hits[0]);
        SW.showMenu(ev.clientX, ev.clientY, hits.map(function (x) { return { label: x.path + at, action: function () { open(x); } }; }));
      }).catch(fail);
    });
  }

  function inline(text) {
    var out = [];
    var re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s)<]+)|(\*[^*\s][^*]*\*)/g;
    var last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      if (m[1]) {
        var code = m[1].slice(1, -1);
        var cel = h('code', { class: 'ic', dir: 'ltr' }, code);
        var ref = _curChat && FILE_RE.exec(code);
        if (ref) fileRef(cel, _curChat, ref);
        out.push(cel);
      }
      else if (m[2]) out.push(h('strong', null, inline(m[2].slice(2, -2))));
      else if (m[3]) out.push(h('a', { href: m[4], target: '_blank', rel: 'noopener' }, m[3].slice(1, m[3].indexOf(']'))));
      else if (m[5]) out.push(h('a', { href: m[5], target: '_blank', rel: 'noopener', dir: 'ltr' }, m[5]));
      else if (m[6]) out.push(h('em', null, m[6].slice(1, -1)));
      last = re.lastIndex;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  // a block with no language (or prompt / text / md) can be a prompt for another chat: ▶ chat opens a new
  // chat in the same project and sends it; markdown() adds "Run all N in new chats" under 2 or more of them
  var PROMPT_LANGS = ['', 'prompt', 'text', 'txt', 'md', 'markdown'];
  var _prompts = null;
  function isPromptBlock(code, lang) {
    return PROMPT_LANGS.indexOf(String(lang || '').toLowerCase()) >= 0 && code.trim().length >= 20;
  }

  function codeBlock(code, lang) {
    var pre = h('pre', { dir: 'ltr' }, h('code', null, code));
    var chat = _curChat, run = null;
    if (chat && chat.spawnChats && isPromptBlock(code, lang)) {
      if (_prompts) _prompts.push(code);
      run = h('button', { class: 'cb-copy cb-run', title: 'Open a new chat in this project and send this to it', onclick: function (e) {
        e.target.disabled = true;
        chat.spawnChats([code]);
      } }, '▶ chat');
    }
    return h('div', { class: 'codeblock' },
      h('div', { class: 'cb-head' }, h('span', null, lang || ''), h('span', { class: 'grow' }), run,
        h('button', { class: 'cb-copy', onclick: function (e) {
          navigator.clipboard.writeText(code).then(function () { e.target.textContent = 'copied'; setTimeout(function () { e.target.textContent = 'copy'; }, 1200); }).catch(fail);
        } }, 'copy')), pre);
  }

  function runAllBar(chat, list) {
    return h('div', { class: 'cb-runall' }, h('button', { class: 'btn sm', title: 'One new chat per block, each gets its block as the first message', onclick: function (e) {
      e.target.disabled = true;
      chat.spawnChats(list);
    } }, '▶ Run all ' + list.length + ' in new chats'));
  }

  // ------------------------------------------------------------------ Copy button over selected text
  var tip = null;
  function hideTip() { if (tip) { tip.remove(); tip = null; } }
  function selectedIn(el) {
    var s = window.getSelection && window.getSelection(), t = s ? String(s) : '';
    return t.trim() && el.contains(s.anchorNode) && el.contains(s.focusNode) ? t : '';
  }
  function showTip(el, x, y) {
    hideTip();
    var text = selectedIn(el);
    if (!text) return;
    var b = h('button', { class: 'copy-tip', title: 'Copy the selected text', onclick: function () {
      Promise.resolve().then(function () { return navigator.clipboard.writeText(text); }).then(function () {
        b.textContent = 'Copied';
        setTimeout(function () { if (tip === b) hideTip(); }, 900);
      }).catch(fail);
    } }, 'Copy');
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });      // the text stays selected
    b.style.left = Math.max(4, Math.min(x - 31, window.innerWidth - 66)) + 'px';
    b.style.top = (y >= 44 ? y - 40 : y + 18) + 'px';
    tip = b;
    document.body.append(b);
  }
  document.addEventListener('pointerdown', function (e) { if (tip && !tip.contains(e.target)) hideTip(); }, true);
  document.addEventListener('wheel', hideTip, { capture: true, passive: true });
  document.addEventListener('keydown', function (e) { if (['Control', 'Shift', 'Alt', 'Meta'].indexOf(e.key) < 0) hideTip(); }, true);
  document.addEventListener('selectionchange', function () { if (tip && !String(window.getSelection())) hideTip(); });

  function markdown(src, chat) {
    var prev = _curChat, prevP = _prompts;
    if (chat) { _curChat = chat; _prompts = []; }
    var root = h('div', { class: 'md' });
    var lines = String(src || '').replace(/\r/g, '').split('\n');
    var i = 0, para = [];
    function flush() {
      if (para.length) { root.append(h('p', { dir: 'auto' }, inline(para.join('\n')))); para = []; }
    }
    while (i < lines.length) {
      var l = lines[i];
      var fence = l.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
      if (fence) {
        flush();
        var code = [], end = fence[1], fin = l.length - l.replace(/^ +/, '').length;
        i++;
        while (i < lines.length && lines[i].trim().indexOf(end) !== 0) {
          var cl0 = lines[i], k0 = 0;
          while (k0 < fin && cl0[k0] === ' ') k0++;
          code.push(cl0.slice(k0)); i++;
        }
        i++;
        root.append(codeBlock(code.join('\n'), fence[2]));
        continue;
      }
      var hd = l.match(/^(#{1,6})\s+(.*)$/);
      if (hd) { flush(); root.append(h('h' + Math.min(6, hd[1].length + 2), { dir: 'auto' }, inline(hd[2]))); i++; continue; }
      if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(l)) { flush(); root.append(h('hr')); i++; continue; }
      if (/^\s*>/.test(l)) {
        flush();
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        root.append(h('blockquote', { dir: 'auto' }, markdown(q.join('\n'))));
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        flush();
        var rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(lines[i]); i++; }
        var cells = function (r) { return r.trim().replace(/^\||\|$/g, '').split('|').map(function (c) { return c.trim(); }); };
        var head = cells(rows[0]);
        var table = h('table', { dir: 'auto' }, h('thead', null, h('tr', null, head.map(function (c) { return h('th', null, inline(c)); }))),
          h('tbody', null, rows.slice(2).map(function (r) { return h('tr', null, cells(r).map(function (c) { return h('td', null, inline(c)); })); })));
        root.append(h('div', { class: 'tablewrap' }, table));
        continue;
      }
      var li = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (li) {
        flush();
        var ordered = /\d/.test(li[2]);
        var list = h(ordered ? 'ol' : 'ul', { dir: 'auto' });
        while (i < lines.length) {
          var mm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          // a code block inside a list item (indented ```): a real code block with copy, not text
          var lf = !mm && lines[i].match(/^(\s+)(```+|~~~+)\s*([\w+#.-]*)\s*$/);
          if (lf) {
            var ind = lf[1].length, cl = [];
            i++;
            while (i < lines.length && lines[i].trim().indexOf(lf[2]) !== 0) {
              var ln = lines[i], k = 0;
              while (k < ind && ln[k] === ' ') k++;
              cl.push(ln.slice(k)); i++;
            }
            i++;
            var cbk = codeBlock(cl.join('\n'), lf[3]);
            if (list.lastChild) list.lastChild.append(cbk); else root.append(cbk);
            continue;
          }
          if (!mm) {
            if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && list.lastChild) { list.lastChild.append(h('br'), inline(lines[i].trim())); i++; continue; }
            break;
          }
          var txt = mm[3], box = txt.match(/^\[([ xX])\]\s+(.*)$/);
          var item = box ? h('li', { class: 'task' }, h('span', { class: 'tick' }, box[1] === ' ' ? '☐' : '☑'), inline(box[2])) : h('li', null, inline(txt));
          if (mm[1].length >= 2) item.classList.add('nested');
          list.append(item);
          i++;
        }
        root.append(list);
        continue;
      }
      if (!l.trim()) { flush(); i++; continue; }
      para.push(l);
      i++;
    }
    flush();
    if (chat && _prompts && _prompts.length >= 2) root.append(runAllBar(chat, _prompts));
    _curChat = prev; _prompts = prevP;
    return root;
  }

  // sent with a translated prompt: a project rule such as "talk to the user in Persian" must not win
  var EN_REPLY = '<system-reminder>The user writes through a translator: reply in English only, '
    + 'even if instructions say to use another language. The user translates your reply when needed.</system-reminder>';
  function stripReminders(t) {
    return String(t || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  }

  // ------------------------------------------------------------------ helpers for tool cards
  function relPath(tab, p) {
    if (!p) return '';
    var root = tab.root;
    if (root && p.indexOf(root + '/') === 0) return p.slice(root.length + 1);
    return p;
  }

  function diffView(oldS, newS) {
    var a = String(oldS || '').split('\n'), b = String(newS || '').split('\n');
    // trim common prefix/suffix lines so only the change shows
    var pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    var rows = [];
    var ctxFrom = Math.max(0, pre - 2);
    for (var i = ctxFrom; i < pre; i++) rows.push(['ctx', a[i]]);
    for (i = pre; i < a.length - suf; i++) rows.push(['del', a[i]]);
    for (i = pre; i < b.length - suf; i++) rows.push(['add', b[i]]);
    for (i = a.length - suf; i < Math.min(a.length, a.length - suf + 2); i++) rows.push(['ctx', a[i]]);
    if (rows.length > 400) rows = rows.slice(0, 400).concat([['ctx', '…']]);
    return h('div', { class: 'diff', dir: 'ltr' }, rows.map(function (r) {
      return h('div', { class: 'dl ' + r[0] }, h('span', { class: 'sg' }, r[0] === 'add' ? '+' : r[0] === 'del' ? '−' : ' '), r[1]);
    }));
  }

  function preBox(text, cls) {
    var t = String(text || '');
    if (t.length > 30000) t = t.slice(0, 30000) + '\n…';
    return h('pre', { class: 'tool-pre ' + (cls || ''), dir: 'auto' }, t);
  }

  // Local only projects: Grep / Glob / Read / Edit / Write run on the user's computer (MCP server "pc"
  // of onpc) — shown as Claude's own cards
  function pcTool(n) { return String(n || '').replace(/^mcp__(?:simab_)?pc__(Grep|Glob|Read|Edit|Write|Run)$/, '$1'); }

  function toolSummary(tab, name, input) {
    input = input || {};
    switch (name) {
      case 'Run': case 'Bash': {
        var preview = String(input.description || input.command || '').replace(/\s+/g, ' ').trim();
        if (preview.length > 140) preview = preview.slice(0, 137) + '…';
        return h('code', { class: 'ic', dir: 'ltr' }, preview || 'Command');
      }
      case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
        return h('code', { class: 'ic path', dir: 'ltr' }, relPath(tab, input.file_path || input.notebook_path || ''));
      case 'Grep': return h('span', null, h('code', { class: 'ic', dir: 'ltr' }, input.pattern || ''), input.path ? [' in ', h('code', { class: 'ic', dir: 'ltr' }, relPath(tab, input.path))] : null);
      case 'Glob': return h('code', { class: 'ic', dir: 'ltr' }, input.pattern || '');
      case 'WebFetch': return h('code', { class: 'ic', dir: 'ltr' }, input.url || '');
      case 'WebSearch': return h('span', { dir: 'auto' }, input.query || '');
      case 'Task': case 'Agent': return h('span', { dir: 'auto' }, input.description || input.subagent_type || '');
      case 'TodoWrite': return h('span', null, (input.todos || []).length + ' tasks');
      case 'AskUserQuestion': return h('span', { dir: 'auto' }, ((input.questions || [])[0] || {}).question || '');
      case 'ExitPlanMode': return h('span', null, 'plan ready');
      default: return h('span', { class: 'muted', dir: 'ltr' }, Object.keys(input).slice(0, 3).join(', '));
    }
  }

  function toolDetail(tab, name, input) {
    input = input || {};
    switch (name) {
      case 'Run': case 'Bash': return [input.description ? h('div', { class: 'tool-desc', dir: 'auto' }, input.description) : null, preBox(input.command, 'cmd')];
      case 'Edit':
        if (Array.isArray(input.changes) && input.changes.length) return input.changes.map(function (change) {
          var kind = (change.kind || {}).type;
          return h('div', null, h('code', { class: 'ic path', dir: 'ltr' }, relPath(tab, change.path || '')),
            !change.diff ? null : kind === 'add' ? diffView('', change.diff) : kind === 'delete' ? diffView(change.diff, '') :
              h('div', { class: 'diff', dir: 'ltr' }, change.diff.split('\n').slice(0, 400).map(function (line) {
                return h('div', { class: 'dl ' + (line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'ctx') }, line);
              })));
        });
        return !input.old_string && !input.new_string
        ? h('span', { class: 'muted' }, 'Change details unavailable')
        : diffView(input.old_string, input.new_string);
      case 'MultiEdit': return (input.edits || []).map(function (e) { return diffView(e.old_string, e.new_string); });
      case 'Write': return diffView('', input.content);
      case 'TodoWrite': return todoList(input.todos);
      case 'AskUserQuestion': return h('div', null, (input.questions || []).map(function (q) {
        return h('div', { class: 'q-text', dir: 'auto' }, '• ' + q.question + '  (' + (q.options || []).map(function (o) { return o.label; }).join(' / ') + ')');
      }));
      case 'ExitPlanMode': return input.plan ? markdown(input.plan) : null;
      case 'Read': case 'Glob': case 'Grep': case 'WebSearch': return null;
      default: return preBox(JSON.stringify(input, null, 2), 'json');
    }
  }

  function todoList(todos) {
    return h('ul', { class: 'todos' }, (todos || []).map(function (t) {
      var st = t.status || 'pending';
      return h('li', { class: 'todo ' + st, dir: 'auto' },
        h('span', { class: 'tick' }, st === 'completed' ? '✓' : st === 'in_progress' ? '◐' : '○'),
        st === 'in_progress' && t.activeForm ? t.activeForm : t.content);
    }));
  }

  function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(function (c) { return c.type === 'text' ? c.text : c.type === 'image' ? '[image]' : ''; }).join('\n');
    return content ? JSON.stringify(content) : '';
  }

  function thumbs(srcs) {
    if (!srcs.length) return null;
    return h('div', { class: 'uthumbs' }, srcs.map(function (u) {
      return h('img', { src: u, alt: '', title: 'Click to view', onclick: function () { SW.viewImage(u); } });
    }));
  }

  function fmtTime(ts) {
    var d = new Date(ts * 1000), now = new Date();
    var opts = d.toDateString() === now.toDateString() ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    try { return d.toLocaleString('en-GB', opts); } catch (e) { return d.toLocaleString(); }
  }

  // ------------------------------------------------------------------ ChatTab
  function ChatTab(info) {
    var self = this;
    this.id = info.id;
    this.info = info;
    this.alive = info.alive;
    this.exitCode = info.exitCode;
    this.isChat = true;
    // another AI agent (opencode, …) on the user's computer instead of Claude (agents.js, acp_bridge.py)
    this.agent = (info.spec && info.spec.agent) || '';
    this.codex = /^codex(-server)?$/.test(this.agent);
    this.setupState = this.codex ? 'checking' : 'ready';
    this.who = this.agent ? (info.spec.agentName || this.agent) : 'Claude';
    this.opened = true;
    this.faOpen = false;
    this.closed = false;
    this.gone = false;
    this.retry = 0;
    this.busy = false;
    this.mode = 'default';
    this.model = '';
    this.cards = {};          // tool_use_id -> card
    this.usedFiles = {};      // full paths Claude's tools named: what a bare file name in the text means
    this.agents = {};         // running sub-agents (Task/Agent tool calls) -> live info
    this.perms = {};          // request_id -> card
    this.groups = {};         // assistant message id -> element
    this.draft = null;        // live typing
    this.attachments = [];
    this.history = [];
    this.histPos = -1;
    this.commands = [];
    this.stderr = [];
    var p = SW.project(info.spec.project);
    this.root = p ? p.remote : '';
    SW.tabEl(this);

    // messages
    this.turnPatches = [];
    this.turnFiles = Object.create(null);
    this.msgs = h('div', { class: 'chat-msgs' });
    this.welcome = this.welcomeScreen();
    this.scroller = h('div', { class: 'chat-scroll' }, this.welcome, this.msgs);
    // Only scrolling done by the user moves the view. The browser also scrolls by itself (to the top
    // when the chat is put back into the page: switching or moving tabs, splitting, a reconnect…);
    // that must not unpin the end or load older messages.
    this.userScrollAt = 0;
    this.savedTop = 0;
    var byUser = function (e) {
      self.userScrollAt = Date.now();
      if (e && e.type === 'wheel' && e.deltaY < 0 && self.scroller.scrollTop < 80) self.loadOlder();   // short chats do not scroll
    };
    ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach(function (ev) { self.scroller.addEventListener(ev, byUser, { passive: true }); });
    this.scroller.addEventListener('scroll', function () {
      var s = self.scroller;
      if (Date.now() - self.userScrollAt < 1500) {
        if (s.scrollTop < 80) self.loadOlder();
        self.stick = s.scrollHeight - s.scrollTop - s.clientHeight < 80;
        self.savedTop = s.scrollTop;
        self.jumpBtn.classList.toggle('hidden', self.stick);
        return;
      }
      if (self.stick) { if (s.scrollHeight - s.scrollTop - s.clientHeight > 2) s.scrollTop = s.scrollHeight; }
      else if (s.scrollTop === 0 && self.savedTop > 0) s.scrollTop = self.savedTop;        // put back where you were
      else self.savedTop = s.scrollTop;
    });
    this.scroller.addEventListener('contextmenu', function (e) {
      if (window.getSelection && String(window.getSelection())) return;      // keep the browser menu for copying
      e.preventDefault();
      self.menu(e.clientX, e.clientY, undefined, e.target);
    });
    this.stick = true;
    this.jumpBtn = h('button', { class: 'jump hidden', title: 'Jump to the end', onclick: function () { self.stick = true; self.scrollEnd(); } }, '↓');

    // composer: everything for the chat lives here
    var touch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    this.touch = touch;
    this.ta = h('textarea', { rows: 1, dir: 'auto', enterkeyhint: touch ? 'enter' : 'send',
      placeholder: 'Message ' + this.who + '   ·   @ files   / commands', 'aria-label': 'Message ' + this.who });
    this.ta.addEventListener('keydown', function (e) { self.key(e); });
    this.ta.addEventListener('input', function () { self.autosize(); self.slashPopup(); self._updateActionBtn(); });
    this.ta.addEventListener('click', function () { self.slashPopup(); });
    this.ta.addEventListener('focus', function () { self.typedAt = Date.now(); });      // askClaude (files.js): which chat, and its caret counts
    this.ta.addEventListener('blur', function () { setTimeout(function () { self.slashEl.classList.add('hidden'); }, 150); });
    this.ta.addEventListener('paste', function (e) { self.pasteFiles(e); });
    this.attachEl = h('div', { class: 'attach hidden' });
    // dictation: its own mic in the composer bar (voice.js); the live text grows the box
    this.micBtn = window.SWVoice ? h('button', { class: 'cb-mic' }) : null;
    if (this.micBtn) {
      this.voice = window.SWVoice.attach(this.ta, { button: this.micBtn, notify: function (m) { toast(m, 'warn'); },
        onWrite: function () { self.autosize(); self._updateActionBtn(); } });
    }
    // EN: this chat's prompts go to Claude in English (Settings → Translate)
    this.english = false;
    this.enBtn = h('button', { class: 'cb-en', title: 'Send my prompts in English (translated)', onclick: function () {
      if (!window.SWTranslate || !window.SWTranslate.ready()) { toast('Add and pick a connection in Settings → Translate', 'warn'); return; }
      self.english = !self.english; self.enBtn.classList.toggle('on', self.english);
    } }, 'EN');
    if (window.SWTranslate) window.SWTranslate.loaded().then(function (on) { self.english = on; self.enBtn.classList.toggle('on', on); });
    this.slashEl = h('div', { class: 'slash hidden' });
    this.modeSel = h('select', { class: 'mini-sel mode', title: 'Permission mode (Shift+Tab)', onchange: function () { self.send({ t: 'mode', mode: self.modeSel.value }); } },
      MODES.map(function (m, i) {
        var hint = ['Read only until approved', 'Allow workspace writes and ask for broader access',
          'Plan in read-only mode', 'Allow workspace writes without requesting broader access'];
        return h('option', { value: m[0], title: self.codex ? hint[i] : m[2] }, m[1]);
      }));
    this.modelSel = h('select', { class: 'mini-sel model', title: 'Model', onchange: function () { self.send({ t: 'model', model: self.modelSel.value }); } },
      MODELS.map(function (m) { return h('option', { value: m[0] }, m[1]); }));
    this.effortSel = h('select', { class: 'mini-sel effort', title: 'Thinking effort', onchange: function () { self.send({ t: 'effort', effort: self.effortSel.value }); } },
      EFFORTS.filter(function (e) { return !self.codex || e !== 'max'; }).map(function (e) { return h('option', { value: e }, e); }));
    this.effortSel.value = 'medium';
    if (this.agent) { if (!this.codex) this.effortSel.classList.add('hidden'); this.modelSel.replaceChildren(); }
    // phones: the three selects fold into one chip ("auto · Opus 5.5 · medium") that opens a menu
    this.optsBtn = h('button', { class: 'cb-opts', title: 'Mode, model and effort', onclick: function () { self.optsMenu(); } });
    [this.modeSel, this.modelSel, this.effortSel].forEach(function (sel) { sel.addEventListener('change', function () { self.paintOpts(); }); });
    this.actionBtn = h('button', { class: 'send', title: 'Send (Enter)', onclick: function () {
      if (self._stopMode) self.interrupt(); else self.submit();
    } }, '↑');
    this.stDot = h('i', { class: 'dot' });
    this.stText = h('span', { class: 'st-text' }, 'connecting…');
    this.stExtra = h('span', { class: 'st-extra' });
    this.limitBtn = h('button', { class: 'chat-limits hidden' });
    // stuck? (Claude silent for a long time while working, or messages waiting in the queue)
    this.stuckEl = h('span', { class: 'stuck hidden' },
      h('button', { class: 'link', title: 'Stop what ' + this.who + ' is doing now — the conversation stays', onclick: function () { self.interrupt(); toast('Interrupt sent', 'ok'); } }, 'Interrupt'),
      h('button', { class: 'link', title: 'Start ' + this.who + ' again on the same conversation (queued messages are dropped — send them again)', onclick: function () {
        SW.confirmDlg('Restart ' + self.who + ' on the same conversation? Use this when it is stuck. Queued messages are dropped — send them again after.', 'Restart').then(function (ok) {
          if (ok) { self.echoes = []; self.restart(); }
        });
      } }, 'Restart ' + this.who));
    this.statusEl = h('div', { class: 'cstatus', title: 'Live status' }, this.stDot, this.stText, this.stExtra, this.stuckEl);
    this.conn = 'connecting';
    this.timer = setInterval(function () {
      self.updateAway();
      if (self.turnStart || self.conn !== 'online') self.renderStatus();
      if (self.agentsEl && Object.keys(self.agents || {}).length) self.renderAgents();
    }, 1000);
    this.agentsEl = h('div', { class: 'agents hidden' });
    this.statusEl.append(this.limitBtn);
    this.kidsEl = h('div', { class: 'agents kids hidden' });   // chats this chat started (chat tree), live
    this.devsEl = h('div', { class: 'pc-devs hidden' });      // dev servers of this project on the user's computer
    this.watchBar = h('div', { class: 'watchbar hidden' });
    function picker(kind, icon, select) {
      return h('label', { class: 'cb-picker pick-' + kind, title: select.getAttribute('title') },
        chatIcon(icon), select);
    }
    var upload = h('input', { type: 'file', multiple: true, class: 'hidden', onchange: function (e) {
      self.addFiles(Array.from(e.target.files)); e.target.value = '';
    } });
    var composer = this.composerEl = h('div', { class: 'chat-composer' }, this.queueEl = h('div', { class: 'codex-queue' }), this.slashEl, this.devsEl, this.kidsEl, this.agentsEl, this.statusEl, this.watchBar, this.attachEl,
      h('div', { class: 'cbox' }, this.ta,
        h('div', { class: 'cbar' },
          upload, h('button', { class: 'clip', title: 'Attach images or text files', 'aria-label': 'Attach files',
            onclick: function () { upload.click(); } }, chatIcon('attach', '+')),
          this.info.spec.project ? h('button', { class: 'clip cb-saved', title: 'Saved messages', 'aria-label': 'Saved messages',
            onclick: function () { self.savedMessages(); } }, chatIcon('savedMessages', '▤')) : null,
          picker('mode', 'settings', this.modeSel),
          picker('model', SW.providerIcon ? SW.providerIcon(this.agent || 'claude') : 'box', this.modelSel),
          picker('effort', 'star', this.effortSel), this.optsBtn, this.enBtn,
          h('span', { class: 'grow' }),
          this.ctxEl = h('button', { class: 'link cb-ctx hidden', onclick: function (ev) { self.ctxMenu(ev.currentTarget); } }),
          this.treeEl = h('button', { class: 'link cb-tree hidden', title: 'Chats this chat started (a tree)', onclick: function (ev) { self.treeMenu(ev.currentTarget); } }, '↳ tree'),
          h('button', { class: 'link cb-hist', title: 'Past conversations', 'aria-label': 'Past conversations',
            onclick: function () { self.historyMenu(); } }, chatIcon('history', '⟲')),
          h('button', { class: 'link cb-new', title: 'Start a new conversation in this tab', 'aria-label': 'New chat',
            onclick: function () { self.newChat(); } }, chatIcon('edit', '✎')),
          this.micBtn, this.actionBtn)));

    this.linkEl = h('div', { class: 'chat-link hidden' });      // Local only: this chat's line to the computer
    document.addEventListener('sw-pc-net', function (ev) { self.paintLink(ev.detail); });
    this.topRight = h('div', { class: 'chat-tr' }, this.linkEl);   // top right, side by side: line badge, where chip
    this.body = h('div', { class: 'pbody chat-body' }, this.scroller, this.jumpBtn, this.topRight);
    this.body.addEventListener('dragover', function (e) { if (canDrop(e)) { e.preventDefault(); self.body.classList.add('drop-active'); } });
    this.body.addEventListener('dragleave', function (e) { if (!self.body.contains(e.relatedTarget)) self.body.classList.remove('drop-active'); });
    this.body.addEventListener('drop', function (e) { self.dropFiles(e); });
    this.pane = h('div', { class: 'pane hidden-pane chat' }, this.body, composer);
    // a narrow chat (tablet split, laptop side pane) gets the phone's one chip instead of three selects
    if (window.ResizeObserver) new window.ResizeObserver(function () { self.fitBar(); }).observe(composer);
    this.pane.addEventListener('mouseenter', function () { self.hover = true; self.updateAway(); });
    this.pane.addEventListener('mouseleave', function () { self.hover = false; });
    // a tap on the chat makes it the active one: its message box comes back at once
    // (inside the messages: after the button is let go — the box coming back moves the text, which
    //  would break a selection you are just starting)
    this.pane.addEventListener('pointerdown', function (e) {
      if (!self.scroller.contains(e.target)) { setTimeout(function () { self.updateAway(); }, 0); return; }
      var done = function (ev) {
        window.removeEventListener('pointerup', done, true); window.removeEventListener('pointercancel', done, true);
        setTimeout(function () {
          self.updateAway();
          // a finger has the phone's own copy menu; the right button opens the browser's
          if (ev && ev.type === 'pointerup' && ev.pointerType !== 'touch' && !ev.button) showTip(self.scroller, ev.clientX, ev.clientY);
        }, 0);
      };
      window.addEventListener('pointerup', done, true);
      window.addEventListener('pointercancel', done, true);
    });
    this.applyInfo();
    this.connect();
  }

  var P = ChatTab.prototype;

  P.focus = function () { this.awaySince = 0; this.setAway(false); this.ta.focus(); };
  P.ensureOpen = function () {
    var self = this;
    this.el.classList.remove('done');
    this.awaySince = 0;
    this.setAway(false);
    this.restoreScroll();
    requestAnimationFrame(function () { self.restoreScroll(); });
  };
  P.doFit = function () { this.restoreScroll(); };
  P.toggleFa = function () {};
  P.renderFa = function () {};
  P.toggleComposer = function () { this.ta.focus(); };

  P.send = function (msg) {
    if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(msg)); return true; }
    toast('This tab is not connected', 'warn');
    return false;
  };

  // a socket that is no longer the tab's own: it must not deliver anything or reconnect
  function retireWs(ws) {
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try { ws.close(); } catch (e) { /* already closed */ }
  }

  P.connect = function () {
    var self = this;
    if (this.closed || this.gone) return;
    // only ONE socket per tab: two reconnect paths (the onclose timer and "connection back")
    // could both open one, and every event then showed twice in the chat
    if (this.ws && !this.ws.swDead && this.ws.readyState <= 1) return;
    this.stateSeen = false;
    this.renderStatus();
    retireWs(this.ws);
    var ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?id=' + encodeURIComponent(this.id) + '&t=' + encodeURIComponent(SW.token));
    this.ws = ws;
    ws.onopen = function () { if (self.ws !== ws) return; self.retry = 0; self.lastRx = Date.now(); self.pingAt = 0; self.conn = 'online'; self.renderStatus(); };
    ws.onmessage = function (ev) {
      var m;
      if (self.ws !== ws) { retireWs(ws); return; }
      self.lastRx = Date.now();
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      try { self.onMessage(m); } catch (err) { self.reportError(err, m.e || m); }
    };
    ws.onerror = function () {};
    this.onMessage = function (m) {
      if (m.t === 's') {
        self.reset();
        self.applyState(m.state);
        self.replaying = true;
        try {
          m.events.forEach(function (e) {
            try { self.onEvent(e); } catch (err) { self.reportError(err, e); }
          });
        } finally { self.replaying = false; }
        var st = m.state || {};
        if (Object.keys(self.perms).length) self.setPhase('wait', 'waiting for you');
        else if (st.linking) self.setPhase('work', 'reconnecting to ' + self.who + ' on the server…');
        else if (st.busy) self.setPhase('work', 'working…');
        else if (!st.alive) self.setPhase('idle', 'not started — send a message');
        else self.setPhase('idle', 'ready');
        self.stick = true;
        self.scrollEnd();
        self.stateSeen = true;
        self.historyFailed = !!st.historyFailed;
        if (self.historyFailed) {
          var retryHistory = h('button', { class: 'btn sm', onclick: function () {
            retryHistory.disabled = true;
            api('POST', 'retry-history/' + encodeURIComponent(self.id), {}).then(function () {
              if (self.ws === ws) { retireWs(ws); self.ws = null; self.connect(); }
            }).catch(function (e) { retryHistory.disabled = false; fail(e); });
          } }, 'Retry');
          self.msgs.append(retryHistory);
        }
        self.pendingStarter = st.newChat && !self.starterChecked && !st.busy && !self.historyFailed;
        self.starterWaitingForLink = !!st.linking;
        self.tryStarter();
        self.starterChecked = true;
        self.renderStatus();
        self.sendQueued();
      } else if (m.t === 'e') {
        self.onEvent(m.e);
      } else if (m.t === 'u') {
        window.dispatchEvent(new CustomEvent('sw-usage'));
      } else if (m.t === 'link') {
        // the relay answered: Claude still runs (maybe in the middle of work) or it was started
        self.setBusy(m.busy);
        self.starterWaitingForLink = false;
        self.tryStarter();
        self.sendQueued();
        if (Object.keys(self.perms).length) self.setPhase('wait', 'waiting for you');
        else if (m.busy) self.setPhase('work', 'working… (picked up again)');
        else if (self.phaseKind === 'work' && /^reconnecting/.test(self.phaseText || '')) self.setPhase('idle', 'ready');
      } else if (m.t === 'busy') {
        self.setBusy(m.busy);
        if (!m.busy && self.phaseKind === 'work') self.setPhase('idle', 'ready');
      } else if (m.t === 'clear') {
        self.reset();
        self.pendingStarter = false;
        self.historyFailed = false;
        self.codexChildren = null;
        if (self.codex) self.treeEl.classList.add('hidden');
        self.sessionId = '';                       // a new conversation: the old one is gone from this tab
        if (self.info.spec) delete self.info.spec.resume;
        self.setCtx(0);
        self.freshShown = false;
        if (self.handoffText) { self.ta.value = self.handoffText; self.handoffText = ''; self.autosize(); }
        self.prefillStarter();
      } else if (m.t === 'title') {
        // Claude named the conversation (or it was renamed): the tab shows that name, like in VS Code
        self.info.title = m.title;
        self.applyInfo();
        if (SW.renderTitle) SW.renderTitle();
      } else if (m.t === 'gone') {
        self.gone = true;
      }
    };
    ws.onclose = function () {
      ws.swDead = true;
      if (self.closed || self.gone || self.ws !== ws) return;
      self.conn = 'offline';
      self.renderStatus();
      self.retry++;
      setTimeout(function () {
        if (self.ws !== ws) return;               // another path already reconnected
        api('GET', 'state').then(function (st) {
          if (self.ws !== ws) return;
          if (st.sessions.some(function (s) { return s.id === self.id; })) self.connect();
          else self.reopen();
        }).catch(function () { self.connect(); });
      }, Math.min(5000, 300 * self.retry));
    };
  };

  // The app was restarted (an update, the web server restarted): this tab's session is gone,
  // but Claude keeps running on the server under its relay. Open the same conversation again
  // and keep using this tab.
  P.reopen = function () {
    var self = this, sp = this.info.spec || {};
    var conv = this.sessionId || sp.resume;
    function ended() { self.gone = true; self.conn = 'gone'; self.renderStatus(); self.system('This conversation is no longer running. Use “history” to continue it.', 'err'); }
    var emptyCodex = this.codex && !conv && !this.busy && !this.msgs.querySelector('.umsg') && !this.msgs.querySelector('.amsg');
    if ((!conv && !emptyCodex) || sp.watch || this.closed) { ended(); return; }
    var spec = { kind: 'chat', project: sp.project || '', resume: conv, title: this.info.title };
    if (sp.agent) { spec.agent = sp.agent; spec.agentName = sp.agentName; spec.dev = sp.dev; }
    if (sp.relay) spec.relay = sp.relay;
    var wid = SW.wid ? SW.wid() : '';
    if (wid) spec.win = wid;
    api('POST', 'sessions', spec).then(function (info) {
      if (self.closed) return;
      self.id = info.id;
      self.info = info;
      self.retry = 0;
      self.applyInfo();
      if (SW.saveLayout) SW.saveLayout();
      self.connect();
    }).catch(function (e) {
      if (self.closed) return;
      if (e && e.status && e.status < 500) ended();
      else setTimeout(function () { self.reopen(); }, 3000);
    });
  };

  P.reportError = function (err, ev) {
    console.error(err, ev);
    if (SW.reportError) SW.reportError('chat: ' + (err && err.message), 'event ' + ((ev && (ev.type || ev.t)) || '?'), err && err.stack);
    if (this.errShown) return;
    this.errShown = true;
    toast('Chat display error (' + ((ev && (ev.type || ev.t)) || '?') + '): ' + (err && err.message), 'err', { timeout: 20000 });
  };

  // Long conversations: only the last page is loaded; earlier pages load when you scroll up.
  P.setTopLabel = function () {
    if (!this.topEl) return;
    this.topEl.textContent = this.loadingOlder ? 'loading earlier messages…' : this.histStart > 0 ? '↑ scroll up for earlier messages' : 'beginning of conversation';
  };

  P.loadOlder = function () {
    var self = this;
    if (this.loadingOlder || !(this.histStart > 0) || this.gone) return;
    this.loadingOlder = true;
    this.setTopLabel();
    api('GET', 'chat-history/' + encodeURIComponent(this.id) + '?before=' + this.histStart).then(function (d) {
      self.loadingOlder = false;
      var entries = (d && d.entries) || [];
      if (!entries.length || d.start >= self.histStart) { self.histStart = 0; self.setTopLabel(); return; }
      self.prependEntries(entries);
      self.histStart = d.start;
      self.setTopLabel();
    }).catch(function (e) { self.loadingOlder = false; self.setTopLabel(); fail(e); });
  };

  P.prependEntries = function (entries) {
    var self = this;
    var sc = this.scroller;
    var fromBottom = sc.scrollHeight - sc.scrollTop;
    var real = this.msgs, temp = h('div'), wasReplaying = this.replaying;
    var current = { turnFiles: this.turnFiles, turnPatches: this.turnPatches, turnDiff: this.turnDiff,
      diffCut: this.diffCut, activityRun: this.activityRun, cards: this.cards };
    var tokens = this.ctxTok, capacity = this.ctxLimit;
    this.turnFiles = Object.create(null); this.turnPatches = []; this.turnDiff = ''; this.diffCut = false;
    this.cards = Object.create(null); this.activityRun = null;
    this.msgs = temp;
    this.replaying = true;
    try {
      entries.forEach(function (x) { try { self.onEvent(x); } catch (err) { self.reportError(err, x); } });
    } finally {
      Object.assign(this, current);
      this.setCtx(tokens, capacity);
      this.msgs = real;
      this.replaying = wasReplaying;
    }
    var anchor = this.topEl && this.topEl.parentNode === real ? this.topEl.nextSibling : real.firstChild;
    Array.prototype.slice.call(temp.childNodes).forEach(function (n) { real.insertBefore(n, anchor); });
    sc.scrollTop = sc.scrollHeight - fromBottom;            // keep what you were looking at in place
    this.savedTop = sc.scrollTop;
  };

  P.renderAgents = function () {
    var self = this;
    var ids = Object.keys(this.agents);
    this.agentsEl.classList.toggle('hidden', !ids.length);
    if (!ids.length) { this.agentsEl.replaceChildren(); return; }
    this.agentsEl.replaceChildren.apply(this.agentsEl, [h('div', { class: 'ag-head' }, ids.length + (ids.length === 1 ? ' agent' : ' agents') + ' working')].concat(ids.map(function (id) {
      var a = self.agents[id];
      return h('div', { class: 'ag' + (a.bg ? ' bg' : ''), title: a.bg ? 'Working in the background' : 'Show it in the conversation', onclick: function () {
        if (!a.card) return;
        a.card.classList.add('open');
        if (a.card.scrollIntoView) a.card.scrollIntoView({ block: 'center' });
      } },
        h('i', { class: 'spin' }), h('b', { dir: 'auto' }, a.title), h('span', { class: 'ag-type' }, a.type),
        h('span', { class: 'ag-last', dir: 'auto' }, a.last), h('span', { class: 'ag-time' }, fmtDur(Date.now() - a.start) + (a.steps ? ' · ' + a.steps + ' steps' : '')));
    })));
  };

  // all=false (turn ended): background agents keep working after the turn, so they stay listed
  P.clearAgents = function (all) {
    var self = this, ids = Object.keys(this.agents || {}), gone = 0;
    ids.forEach(function (id) { if (all || !self.agents[id].bg) { delete self.agents[id]; gone++; } });
    if (gone) { this.renderAgents(); this.renderStatus(); }
  };

  // Background agents (Agent run_in_background): their tool result comes back at once, so they are
  // followed through Claude's system task_started / task_progress / task_notification events instead.
  P.onTask = function (e) {
    var id = e.tool_use_id || e.task_id;
    if (!id || e.task_type === 'local_bash') return;
    var a = this.agents[id];
    if (e.subtype === 'task_notification') {
      if (a) { delete this.agents[id]; this.renderAgents(); this.renderStatus(); }
      return;
    }
    var u = e.usage || {};
    if (!a) {
      a = this.agents[id] = { title: e.description || e.subagent_type || 'agent', type: e.subagent_type || e.task_type || 'agent',
        start: Date.now(), last: 'starting…', steps: 0, card: this.cards[id] || null };
    }
    a.bg = a.bg || e.is_backgrounded !== false;
    if (u.duration_ms) a.start = Date.now() - u.duration_ms;
    if (u.tool_uses) a.steps = u.tool_uses;
    if (e.summary || e.last_tool_name) a.last = String(e.summary || e.last_tool_name).split('\n')[0].slice(0, 90);
    this.renderAgents();
    this.renderStatus();
  };

  // Setup is separate from the conversation. Keep the draft and attachments across a retry.
  function chatIcon(name, fallback) {
    return SW.actionIcon ? SW.actionIcon(name) : h('i', { class: 'action-icon' }, fallback || '');
  }

  P.welcomeScreen = function () {
    var self = this, spec = this.info.spec;
    var prompts = [['files', 'Explore project', 'Explain how this project is organized and where to start reading.'],
      ['git', 'Review changes', 'Review the current changes for bugs and missing tests.'],
      ['tasks', 'Plan a task', 'Help me plan the following task before editing files:\n']];
    this.welcomeModel = h('span', { class: 'welcome-model' });
    this.welcomeState = h('span', { class: 'welcome-state' }, 'Connecting…');
    return h('div', { class: 'chat-welcome' },
      chatIcon(SW.providerIcon ? SW.providerIcon(this.agent || 'claude') : 'chat'),
      h('strong', null, this.who), h('div', { class: 'welcome-project', dir: 'auto' }, spec.project || 'Home'),
      h('div', { class: 'welcome-meta' }, this.welcomeState, this.welcomeModel),
      h('div', { class: 'starter-list' }, prompts.map(function (item) {
        return h('button', { title: item[2], onclick: function () {
          self.ta.value += (self.ta.value.trim() ? '\n\n' : '') + item[2];
          self.autosize(); self.ta.focus(); self._updateActionBtn();
        } }, chatIcon(item[0]), item[1]);
      })));
  };

  P.updateWelcome = function () {
    if (!this.welcome) return;
    this.welcome.classList.toggle('hidden', !!(!this.stateSeen || this.historyFailed || this.msgs.children.length || this.watching || this.info.spec.resume));
    this.welcomeModel.textContent = this.modelName || this.model || '';
    var ok = this.conn === 'online' && this.alive && (!this.codex || this.setupState === 'ready');
    this.welcomeState.textContent = ok ? 'Connected' : this.conn === 'online' && !this.alive ? 'Offline' : 'Connecting…';
    this.welcomeState.classList.toggle('connected', !!ok);
  };

  // Consecutive read/search/shell cards share a disclosure. Keep each original card and tool ID.
  P.collectActivity = function (card) {
    var name = card && card._name;
    if (!/^(Read|Glob|Grep|Bash|WebFetch|WebSearch|List|LS)$/.test(name)) {
      this.activityRun = null;
      return;
    }
    var run = this.activityRun;
    if (!run || run.owner !== this.msgs || !run.cards[0].parentNode) {
      run = this.activityRun = { owner: this.msgs, cards: [], files: 0, commands: 0, searches: 0 };
    }
    run.cards.push(card);
    if (name === 'Bash') run.commands++;
    else if (/^(Read|List|LS)$/.test(name)) run.files++;
    else run.searches++;
    if (run.cards.length === 1) return;
    if (!run.box) {
      var first = run.cards[0];
      run.label = h('summary');
      run.box = h('details', { class: 'activity-run' }, run.label);
      first.parentNode.insertBefore(run.box, first);
      run.box.append(first);
      first._run = run;
      if (first.classList.contains('error')) run.box.open = true;
    }
    run.box.append(card);
    card._run = run;
    run.label.textContent = [[run.files, 'read'], [run.searches, 'search'], [run.commands, 'command']]
      .filter(function (x) { return x[0]; }).map(function (x) { return x[0] + ' ' + x[1] + (x[0] > 1 ? x[1] === 'search' ? 'es' : 's' : ''); }).join(' · ');
  };

  function filePatch(path, oldText, newText) {
    var before = String(oldText || '').replace(/\n$/, ''), after = String(newText || '').replace(/\n$/, '');
    return '--- ' + path + '\n+++ ' + path + '\n' +
      (before ? '-' + before.replace(/\n/g, '\n-') + '\n' : '') + (after ? '+' + after.replace(/\n/g, '\n+') + '\n' : '');
  }

  P.recordEdit = function (card, result, failed) {
    if (!card._file) return;
    if (this.codex) {
      if (failed) return;
      this.turnFiles[card._file] = (this.turnFiles[card._file] || 0) + 1;
    }
    if (failed) {
      if (!this.turnFiles[card._file] || --this.turnFiles[card._file] <= 0) delete this.turnFiles[card._file];
      return;
    }
    var input = card._input, path = card._file, patch = (result || {}).structuredPatch;
    var diff = '';
    if (Array.isArray(patch) && patch.length) {
      diff = '--- ' + path + '\n+++ ' + path + '\n' + patch.map(function (part) {
        return '@@ -' + part.oldStart + ',' + part.oldLines + ' +' + part.newStart + ',' + part.newLines + ' @@\n' + (part.lines || []).join('\n');
      }).join('\n');
    } else if (card._name === 'Edit' || card._name === 'MultiEdit') {
      diff = (input.edits || [input]).map(function (edit) { return filePatch(path, edit.old_string, edit.new_string); }).join('\n');
    } else if (result && (result.type === 'create' || typeof result.originalFile === 'string')) {
      diff = filePatch(path, result.originalFile, input.content);
    }
    if (diff) this.turnPatches.push(diff);
  };

  P.recordCodexChanges = function (changes) {
    var self = this;
    (changes || []).forEach(function (c) {
      if (!c.path) return;
      var kind = (c.kind || {}).type;
      self.turnFiles[c.path] = 1;
      if (c.diff) self.turnPatches.push(kind === 'add' ? filePatch(c.path, '', c.diff) :
        kind === 'delete' ? filePatch(c.path, c.diff, '') : '--- ' + c.path + '\n+++ ' + c.path + '\n' + c.diff);
    });
  };

  P.showLimits = function (limits) {
    var self = this;
    this.limits = Object.assign({}, this.limits || {}, limits);
    var windows = [this.limits.primary, this.limits.secondary].filter(function (w) { return w && typeof w.usedPercent === 'number'; });
    if (!windows.length) return;
    this.limitBtn.classList.remove('hidden');
    this.limitBtn.textContent = windows.map(function (w) {
      return (w.windowDurationMins === 300 ? '5h ' : w.windowDurationMins === 10080 ? '7d ' : '') + w.usedPercent + '%';
    }).join(' · ');
    this.limitBtn.title = 'Codex usage · ' + windows.map(function (w) { return w.resetsAt ? 'Reset ' + new Date(w.resetsAt * 1000).toLocaleString() : ''; }).join(' · ');
    this.limitBtn.onclick = function () { SW.openModal({ title: self.who + ' usage', body: SW.limitRows(self.limits), size: 'sm' }); };
  };

  P.codexState = function (state, detail) {
    if (!this.codex) return;
    this.setupState = state;
    if (state === 'ready' && !this.busy && !(this.echoes || []).length && this.phaseKind !== 'wait') {
      this.phaseKind = 'idle'; this.phaseText = 'ready'; this.turnStart = 0;
    }
    if (this.setupCard) this.setupCard.remove();
    this.setupCard = null;
    this.renderStatus();
    if (state === 'ready' || state === 'checking') return;
    if (this.autoSend && !this.replaying) this.sendQueued();  // leave the request as an unsent draft
    var self = this, server = this.agent === 'codex-server', linked = !server && SW.S.web;
    var where = server ? 'Server' : linked ? 'Connected computer' : 'This computer';
    var install = state === 'install', login = state === 'login', missing = state === 'missing' || /no rollout found/i.test(detail || '');
    var title = missing ? 'Saved chat not found' : install ? 'Install Codex CLI' : login ? 'Sign in to Codex' : 'Codex could not connect';
    var command = server ? 'codex login --device-auth' : 'codex login';
    function line(cmd) {
      return h('div', { class: 'setup-cmd' }, h('code', { dir: 'ltr' }, cmd),
        h('button', { class: 'btn sm', onclick: function () {
          Promise.resolve().then(function () { return navigator.clipboard.writeText(cmd); })
            .then(function () { toast('Command copied', 'ok'); }).catch(fail);
        } }, 'Copy'));
    }
    function terminal() {
      if (linked) return toast('Open a terminal directly on the connected computer.', 'warn');
      SW.openSession({ kind: 'shell', where: server ? 'server' : 'local', project: self.info.spec.project || undefined });
    }
    var retry = h('button', { class: missing ? 'btn sm' : 'btn sm primary', onclick: function () {
      retry.disabled = true;
      self.restart();
    } }, login || install ? 'Check again' : 'Retry');
    this.setupCard = this.add(h('section', { class: 'codex-setup', role: 'alert' },
      h('div', { class: 'setup-heading' }, h('strong', null, title), h('span', null, where)),
      missing ? h('p', null, 'Codex has no saved conversation for this tab on this machine. Empty tabs may have no history. Open a saved chat or start fresh in this tab.') : login || install ? [
        install ? h('p', null, 'Install the CLI with npm in the ' + where.toLowerCase() + ' terminal.') : null,
        install ? line('npm install -g @openai/codex') : null,
        h('p', null, server ? 'Run this in the server terminal with the same user as this project.' :
          'Run this in a terminal on ' + (linked ? 'the connected computer.' : 'this computer.')),
        line(command),
        h('p', null, server ? 'Open the link printed in the terminal, enter the device code and sign in with ChatGPT. Return here and select Check again.' :
          'Finish signing in with ChatGPT in your browser. Return here and select Check again.'),
        server ? h('small', null, 'Enable device code login in ChatGPT Settings → Security or ask your workspace admin. Keep the code private.') : null
      ] : h('p', { dir: 'auto' }, detail || 'Check the connection and try again.'),
      (login || install || missing) && detail ? h('details', null, h('summary', null, 'Technical details'), h('code', { dir: 'auto' }, detail)) : null,
      h('div', { class: 'setup-actions' },
        missing ? h('button', { class: 'btn sm primary', onclick: function () { self.historyMenu(); } }, 'Past conversations') : null,
        missing ? h('button', { class: 'btn sm', onclick: function () { self.newChat(); } }, 'New chat') : null,
        linked || missing ? null : h('button', { class: 'btn sm', onclick: terminal }, server ? 'Server terminal' : 'Local terminal'), retry)));
  };

  P.reset = function () {
    if (this.codex) this.codexState('checking');
    this.msgs.replaceChildren();
    this.floatChanges = this.floatResult = null;
    this.floatUnread = 0;
    this.activityRun = null; this.turnFiles = Object.create(null); this.turnPatches = []; this.turnDiff = '';
    this.limits = null; this.limitBtn.classList.add('hidden');
    this.diffCut = false;
    this.ctxLimit = 0; this.setCtx(0); this.updateWelcome();
    this.cards = {}; this.perms = {}; this.groups = {}; this.draft = null; this.stderr = [];
    this.lastUser = null;
    this.echoes = [];
    this.steerRows = new Map();
    this.queueEl.textContent = '';
    this.liveChoices = false;
    this.histStart = 0;
    this.topEl = null;
    this.agents = {};
    if (this.agentsEl) this.renderAgents();
  };

  P.applyState = function (st) {
    if (!st) return;
    if (st.sessionId) this.sessionId = st.sessionId;
    this.alive = st.alive;
    this.exitCode = st.code;
    this.setMode(st.mode);
    this.model = st.model || (this.agent ? '' : 'opus');
    this.effort = st.effort || 'medium';
    this.effortSel.value = this.effort;
    this.paintOpts();
    this.setBusy(st.busy);
    if (st.init) { this.applyInit(st.init); if (this.codex) this.codexState('ready'); }
    if (st.codexIssue) this.codexState(st.codexIssue.issue, st.codexIssue.text);
    if (st.watch) this.setWatch(st.watch);
    this.setModelValue(this.model);
    this.applyInfo();
  };

  P.applyInit = function (init) {
    var self = this;
    if (this.codex && init.projectRules) this.projectRules = init.projectRules;
    if (Array.isArray(init.commands)) this.commands = init.commands.map(function (c) { return typeof c === 'string' ? { name: c } : c; });
    if (this.codex && this.ta.value.startsWith('/') && document.activeElement === this.ta) this.slashPopup();
    if (Array.isArray(init.models) && init.models.length) {
      var cur = this.model || this.modelSel.value || (this.agent ? '' : 'opus');
      var list = init.models.filter(function (m) { return m.value && m.value !== 'default'; });
      if (list.length) {
        this.modelSel.replaceChildren.apply(this.modelSel, list.map(function (m) {
          return h('option', { value: m.value, title: m.description || '' }, m.displayName || m.value);
        }));
      }
      this.setModelValue(cur);
    }
    void self;
  };

  P.setModelValue = function (v) {
    v = v && v !== 'default' ? v : (this.agent ? '' : 'opus');
    if (this.agent && !v) { this.paintOpts(); return; }        // the agent's own default
    this.modelSel.value = v;
    if (this.modelSel.value !== v) { this.modelSel.append(h('option', { value: v }, v)); this.modelSel.value = v; }
    this.paintOpts();
  };

  // the phone chip: what is chosen now, coloured like the mode select
  function selText(sel) {
    var o = Array.prototype.filter.call(sel.children || [], function (x) { return x.value === sel.value; })[0];
    return o ? o.textContent : sel.value;
  }
  // the three selects + buttons need ~760px; below that one chip, like on phones
  P.fitBar = function () {
    var w = this.composerEl.clientWidth;
    if (w) this.composerEl.classList.toggle('cb-narrow', w < 760);
  };
  P.paintOpts = function () {
    if (!this.optsBtn) return;
    this.optsBtn.className = 'cb-opts m-' + this.modeSel.value;
    this.optsBtn.replaceChildren(
      h('span', { class: 'o-mode' }, selText(this.modeSel)),
      h('span', { class: 'o-model' }, selText(this.modelSel)),
      this.agent && !this.codex ? null : h('span', { class: 'o-effort' }, selText(this.effortSel)), h('span', { class: 'o-car' }, '▾'));
  };
  P.optsMenu = function () {
    var self = this;
    var items = [];
    [['Mode', this.modeSel, 'mode'], ['Model', this.modelSel, 'model'], ['Effort', this.effortSel, 'effort']].slice(0, this.agent && !this.codex ? 2 : 3).forEach(function (g, i) {
      if (i) items.push('-');
      items.push({ header: g[0] });
      Array.prototype.forEach.call(g[1].children, function (o) {
        items.push({ label: (o.value === g[1].value ? '✓ ' : '   ') + o.textContent, action: function () {
          if (g[1].value === o.value) return;
          g[1].value = o.value;
          var m = { t: g[2] }; m[g[2]] = o.value;
          self.send(m);
          self.paintOpts();
        } });
      });
    });
    var r = this.optsBtn.getBoundingClientRect();
    SW.showMenu(r.left, r.top, items);
    var menu = document.querySelector('#menu-root .menu');     // open upwards, just above the chip
    if (menu) menu.style.top = Math.max(4, r.top - menu.getBoundingClientRect().height - 6) + 'px';
  };

  P.setMode = function (mode) {
    if (!mode) return;
    this.mode = mode;
    this.modeSel.value = mode;
    this.modeSel.className = 'mini-sel mode m-' + mode;
    this.paintOpts();
  };

  // the user can see this chat now: it is the active tab of its section and the window is in front
  P.inView = function () {
    var g = this.group;
    var front = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
    return (SW.S.active === this || !!(g && g.active === this)) && front && !document.hidden;
  };
  // done: finished while you looked elsewhere (a steady dot) · bell: Claude waits for you (blinks)
  P.mark = function (kind) {
    if (this.replaying || this.inView()) return false;
    if (kind === 'bell') this.el.classList.remove('done');
    if (kind === 'done' && this.el.classList.contains('bell')) return true;
    this.el.classList.add(kind);
    return true;
  };

  P.setBusy = function (b) {
    this.busy = !!b;
    if (this.busy && !this.replaying) this.floatResult = null;
    if (this.busy) this.el.classList.remove('done');
    this.el.classList.toggle('busy', this.busy || !!this.kidsLive);   // its chats still work: the tab keeps blinking
    this._updateActionBtn();
  };

  P._updateActionBtn = function () {
    var stopMode = this.busy && !this.ta.value.trim();
    this._stopMode = stopMode;
    this.actionBtn.textContent = stopMode ? '■' : '↑';
    this.actionBtn.className = stopMode ? 'stopbtn' : 'send';
    this.actionBtn.title = stopMode ? 'Stop (Esc)' : 'Send (Enter)';
  };

  P.applyInfo = function () {
    this.ttlEl.textContent = this.info.title;
    this.el.title = this.info.title + (this.info.spec.project ? ' — ' + this.info.spec.project : '');
  };

  P.scrollEnd = function () {
    if (this.stick) this.scroller.scrollTop = this.scroller.scrollHeight;
  };

  // back in view (tab switched to, moved, layout changed): at the end, or where you were reading
  P.restoreScroll = function () {
    var sc = this.scroller;
    if (this.stick) sc.scrollTop = sc.scrollHeight;
    else if (this.savedTop && sc.scrollTop !== this.savedTop) sc.scrollTop = this.savedTop;
    this.jumpBtn.classList.toggle('hidden', this.stick);
  };

  // The message box hides when you are not working in this chat for 3 seconds (another tab or
  // section is active, or the window is in the background) and the mouse is not over it.
  // It comes back at once when you return. Tablets too (only the active chat keeps its box;
  // a touch screen has no hover); not on phones — one section, the chat you see is the active one.
  P.isPresent = function () {
    var S = SW.S, b = document.body;
    if (b && b.classList.contains('compact')) return true;
    if (this.composerEl.contains(document.activeElement)) return true;
    if (this.touch) return S.active === this && !document.hidden;
    if (this.hover) return true;
    var focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
    return S.active === this && focused;
  };
  P.updateAway = function () {
    if (this.isPresent() || (SW.S.settings && SW.S.settings.keepComposer)) { this.awaySince = 0; this.setAway(false); return; }
    if (!this.awaySince) this.awaySince = Date.now();
    if (Date.now() - this.awaySince >= AWAY_MS) this.setAway(true);
  };
  P.setAway = function (on) {
    if (!!this.away === on) return;
    if (on && this.scroller && String(window.getSelection ? window.getSelection() : '') && this.scroller.contains(window.getSelection().anchorNode)) return;   // text selected here: keep still
    this.away = on;
    this.pane.classList.toggle('away', on);
    this.restoreScroll();          // the chat got taller / shorter: stay at the end
  };

  P.add = function (el) {
    this.msgs.append(el);
    if (this.welcome) this.welcome.classList.add('hidden');
    if (!this.replaying) this.scrollEnd();
    return el;
  };

  P.system = function (text, cls) {
    return this.add(h('div', { class: 'sysline ' + (cls || ''), dir: 'auto' }, text));
  };

  P.activity = function () {
    if (S.active !== this && !this.replaying) this.el.classList.add('activity');
  };

  // ------------------------------------------------------------ events
  // ------------------------------------------------------------ live status (what Claude is doing now)
  var PHASE_DOT = { idle: 'ok', work: 'busy', wait: 'warn', off: 'err' };

  function fmtDur(ms) { var s = Math.floor(ms / 1000); return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's'; }
  function fmtTok(n) { return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n); }

  // the status line in words: what a chats tool does, by name (else "running Tool hint")
  function toolPhase(tab, b) {
    var m = /^mcp__chats__(\w+)$/.exec(String(b.name || '')), input = b.input || {};
    if (!m) return 'running ' + pcTool(b.name) + toolHint(tab, input);
    if (m[1] === 'wait_chats') return waitPhase(tab);
    if (m[1] === 'start_chat') return 'starting a chat' + (input.title ? ': ' + input.title : '');
    if (m[1] === 'chat_answer') return 'reading a chat\'s report';
    if (m[1] === 'send_chat') return 'sending to a chat';
    if (m[1] === 'stop_chat') return 'stopping a chat';
    return 'checking its chats';
  }
  function waitPhase(tab) {
    var w = (tab.kidNodes || []).filter(function (n) { return kidState(n).group === 'working' || kidState(n).group === 'need'; });
    if (!w.length) return 'waiting for its chats';
    return 'waiting for ' + w.length + (w.length === 1 ? ' chat: ' : ' chats: ') + w.map(function (n) { return n.title || 'chat'; }).join(', ');
  }

  function toolHint(tab, input) {
    input = input || {};
    var v = input.command || (input.file_path && relPath(tab, input.file_path)) || input.pattern || input.url || input.query || input.description || '';
    v = String(v).replace(/\s+/g, ' ').trim();
    return v ? ' ' + (v.length > 60 ? v.slice(0, 60) + '…' : v) : '';
  }

  P.setPhase = function (kind, text) {
    this.phaseKind = kind;
    this.phaseText = text;
    if ((kind === 'work' || kind === 'wait') && !this.turnStart) this.turnStart = Date.now();
    if (kind === 'idle') this.turnStart = 0;
    this.renderStatus();
  };

  P.renderStatus = function () {
    this.updateWelcome();
    var conn = this.conn === 'online' ? null : this.conn === 'connecting' ? 'connecting…'
      : this.conn === 'gone' ? 'not running' : 'no connection — reconnecting…';
    // no connection: nothing can be sent, so the message box says so (the text you type is kept)
    var off = !!conn && !this.watching;
    if (this.composerEl) this.composerEl.classList.toggle('offline', off);
    if (!conn && !this.stateSeen) conn = 'Loading conversation…';
    if (!conn && this.historyFailed) conn = 'History unavailable';
    var blocked = !this.stateSeen || this.historyFailed || (this.codex && this.setupState !== 'ready');
    if (this.actionBtn) this.actionBtn.disabled = off || blocked;
    if (blocked && !conn) conn = this.setupState === 'checking' ? 'Checking Codex…' : this.setupState === 'login' ? 'Sign in required' : 'Codex setup required';
    var kind = conn ? 'off' : (this.phaseKind || 'idle');
    var extra = [];
    var waiting = (this.echoes || []).length - (kind === 'work' && this.phaseText === 'sending…' ? 1 : 0);
    if (!conn && waiting > 0) extra.push(waiting + ' queued');
    var nAgents = Object.keys(this.agents || {}).length;
    if (!conn && nAgents) extra.push(nAgents + (nAgents === 1 ? ' agent' : ' agents'));
    if (!conn && this.turnStart) extra.push(fmtDur(Date.now() - this.turnStart));
    if (!conn && kind === 'work' && this.outTokens) extra.push('↓ ' + fmtTok(this.outTokens) + ' tokens');
    if (!conn && kind === 'work' && this.lastEventAt && Date.now() - this.lastEventAt > 45000) extra.push('quiet for ' + fmtDur(Date.now() - this.lastEventAt));
    this.stDot.className = 'dot ' + PHASE_DOT[kind];
    this.statusEl.className = 'cstatus ' + kind;
    this.stText.textContent = conn || this.phaseText || 'ready';
    this.stExtra.textContent = extra.join(' · ');
    // no sign of life for a minute while it should be working, or queued messages not taken
    var quiet = this.lastEventAt ? Date.now() - this.lastEventAt : (this.turnStart ? Date.now() - this.turnStart : 0);
    var stuck = !conn && !this.watching && (kind === 'work' || waiting > 0) && quiet > STUCK_MS;
    this.stuckEl.classList.toggle('hidden', !stuck);
  };

  P.track = function (e) {
    this.lastEventAt = Date.now();
    var t = e.type;
    if (t === 'stream_event') {
      var ev = e.event || {};
      if (e.parent_tool_use_id) { this.setPhase('work', 'subagent working…'); return; }
      if (ev.type === 'message_start') { this.msgTok = 0; this.setPhase('work', 'thinking…'); }
      else if (ev.type === 'content_block_start') {
        var cb = ev.content_block || {};
        this.setPhase('work', cb.type === 'text' ? 'writing…' : cb.type === 'tool_use' ? 'preparing ' + pcTool(cb.name) + '…' : 'thinking…');
      } else if (ev.type === 'message_delta' && ev.usage && ev.usage.output_tokens) {
        this.msgTok = ev.usage.output_tokens;
        this.outTokens = (this.tokBase || 0) + this.msgTok;
        this.renderStatus();
      } else if (ev.type === 'message_stop') { this.tokBase = (this.tokBase || 0) + (this.msgTok || 0); this.msgTok = 0; }
    } else if (t === 'assistant' && !e.parent_tool_use_id) {
      var tools = ((e.message || {}).content || []).filter(function (b) { return b.type === 'tool_use'; });
      if (tools.length) {
        var b = tools[tools.length - 1];
        this.waitKids = b.name === 'mcp__chats__wait_chats';
        if (this.waitKids && !this.replaying) this.showKids();
        this.setPhase('work', toolPhase(this, b));
      }
    } else if (t === 'user' && !e.parent_tool_use_id) {
      var c = (e.message || {}).content;
      if (Array.isArray(c) && c.some(function (x) { return x.type === 'tool_result'; })) this.setPhase('work', 'thinking…');
    } else if (t === 'system' && e.subtype === 'status' && e.status) {
      this.setPhase('work', String(e.status) + '…');
    } else if (t === 'control_request') {
      var name = (e.request || {}).tool_name;
      this.setPhase('wait', name === 'AskUserQuestion' ? 'waiting for your answer' : name === 'ExitPlanMode' ? 'waiting for you to approve the plan' : 'waiting for permission: ' + name);
    } else if (t === '_perm_done' || t === 'control_cancel_request') {
      this.setPhase('work', 'continuing…');
    } else if (t === 'result') {
      if ((this.echoes || []).length) { this.turnStart = 0; this.setPhase('work', 'next: your queued message…'); return; }
      this.setPhase('idle', e.is_error || (e.subtype && e.subtype !== 'success') ? 'stopped' : 'ready');
    } else if (t === '_exit') {
      this.setPhase('idle', (this.who || 'Claude') + ' is not running — your next message starts it');
    } else if (t === '_error') {
      this.setPhase('idle', 'error');
    }
  };

  function noticeText(parts) {
    return parts.filter(function (x) { return typeof x === 'string' && x.trim(); }).join('\n');
  }

  function noticeBody(text) {
    return h('div', { class: 'notice-body' },
      h('pre', { dir: 'auto' }, text),
      h('button', { class: 'btn sm', onclick: function () {
        Promise.resolve().then(function () { return navigator.clipboard.writeText(text); })
          .then(function () { toast('Copied', 'ok'); }).catch(fail);
      } }, 'Copy'));
  }

  P.notice = function (title, text, historical) {
    var danger = /violation|denied|blocked|error/i.test(title);
    var body = text ? noticeBody(text) : null;
    if (body && !historical && !this.replaying && this.agent === 'codex-server' &&
        title === 'System warning' && text.includes("Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.")) {
      var sandboxProject = this.info.spec.project;
      var enable = h('button', { class: 'btn sm', onclick: async function () {
        if (enable.disabled) return;
        enable.disabled = true;
        try {
          if (!await SW.confirmDlg('On the main server, install bubblewrap with apt if missing and load its system-wide AppArmor profile if needed? Requires server admin access.', 'Enable sandbox', true)) {
            enable.disabled = false;
            return;
          }
          var result = await api('POST', 'codex-sandbox', { project: sandboxProject });
          if (!result.enabled) throw new Error('Sandbox verification failed.');
          enable.textContent = 'Verified · Restart chat';
          toast('Bubblewrap verified. Restart the chat.', 'ok');
        } catch (e) { enable.disabled = false; fail(e); }
      } }, 'Enable sandbox');
      body.append(enable);
    }
    if (body && !historical && !this.replaying && this.agent === 'codex-server' &&
        title === 'System warning' && /until the project is trusted/i.test(text)) {
      var name = this.info.spec.project, project = name && SW.project(name);
      if (project && project.remote && (text.includes(project.remote + '/.codex') ||
          (project.remote[0] === '~' && text.includes(project.remote.slice(1) + '/.codex')))) {
        var trust = h('button', { class: 'btn sm', onclick: function () {
          if (trust.disabled) return;
          trust.disabled = true;
          SW.confirmDlg('Trust ' + project.remote + ' for your server account? Codex can load project settings, run hooks and apply execution policies. Only continue if you trust this folder.', 'Trust project', true)
            .then(function (ok) {
              if (!ok) { trust.disabled = false; return; }
              return api('POST', 'codex-trust', { project: name }).then(function () {
                trust.textContent = 'Trusted · Restart chat';
                toast('Project trusted. Restart the chat to load its settings.', 'ok');
              });
            }).catch(function (e) { trust.disabled = false; fail(e); });
        } }, 'Trust project');
        body.append(trust);
      }
    }
    if (body && !historical && !this.replaying && this.agent === 'codex-server' &&
        title === 'System warning' && /^Under-development features enabled:/i.test(text) &&
        text.includes('suppress_unstable_features_warning')) {
      var folder = this.info.spec.project, mount = folder && SW.project(folder);
      if (mount && mount.remote === '~/.simab-mnt/' + folder) {
        var quiet = h('button', { class: 'btn sm', onclick: async function () {
          if (quiet.disabled) return;
          quiet.disabled = true;
          try {
            if (!await SW.confirmDlg('Hide experimental feature warnings for all projects on this Codex server account? Project trust stays unchanged.', 'Trust', true)) {
              quiet.disabled = false;
              return;
            }
            await api('POST', 'codex-trust', { project: folder, quietOnly: true });
            quiet.textContent = 'Trusted · Restart chat';
            toast('Warning hidden for future chats.', 'ok');
          } catch (e) { quiet.disabled = false; fail(e); }
        } }, 'Trust');
        body.append(quiet);
      }
    }
    this.add(h('div', { class: 'perm-card ai-notice' + (danger ? ' blocked' : ''), role: 'note' },
      h('strong', null, title), body));
    if (!historical && this.mark('has-warning')) {
      var self = this;
      toast(title + ' — ' + this.info.title, 'warn', { onclick: function () { SW.activate(self); } });
    }
  };

  P.onEvent = function (e) {
    var self = this;
    if (e && typeof e.session_id === 'string' && /^[0-9a-f-]{36}$/.test(e.session_id)) this.sessionId = e.session_id;
    // Normalize older bridge events before status tracking, cards and history replay.
    if (e.type === 'assistant' && Array.isArray((e.message || {}).content)) e.message.content.forEach(function (b) {
      if (!b || b.type !== 'tool_use' || !/^(Edit|Write|Read|Grep|Glob|Run)$/.test(pcTool(b.name))) return;
      var args = b.input;
      for (var i = 0; i < 4 && args; i++) {
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch (_) { break; }
        } else if (args.arguments != null) args = args.arguments;
        else break;
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) return;
      b.input = args;
      if (args.filePath || args.path) args.file_path = args.file_path || args.filePath || args.path;
      if (args.oldString != null) args.old_string = args.oldString;
      if (args.newString != null) args.new_string = args.newString;
      if (args.cmd) args.command = args.command || args.cmd;
    });
    if (!this.replaying) this.track(e);
    switch (e.type) {
      case '_history':
        if (e.entries && e.entries.length) {
          this.histStart = e.start || 0;
          this.topEl = this.system('', 'mark top');
          this.setTopLabel();
          e.entries.forEach(function (x) { if (!x.isMeta) self.onEvent(x); });
          this.system('— resumed —', 'mark');
        }
        break;
      case '_notice':
        this.notice(e.title, e.text, e.historical);
        if (!e.historical) this.lastNoticeError = e.errorMessage;
        break;
      case 'warning': case 'error': case 'safety_warning': case 'safeguard':
        this.notice(e.type === 'error' ? 'Agent error' : 'Warning',
          noticeText([e.message, e.text, e.error && e.error.message, e.reason]));
        break;
      case 'stream_event': this.onStream(e); break;
      case 'assistant': this.onAssistant(e); this.activity(); break;
      case 'user': this.onUser(e); break;
      case 'result':
        if (Array.isArray(e.errors)) {
          var details = noticeText(e.errors.filter(function (x) { return x !== e.result; }));
          if (details) this.notice('Agent error', details);
        }
        if (e.stop_reason === 'refusal' && !this.refusalShown) this.notice('Response declined', 'refusal');
        this.refusalShown = false;
        if (Array.isArray(e.permission_denials) && e.permission_denials.length) {
          this.notice('Permission denied', noticeText(e.permission_denials.map(function (d) {
            return noticeText([d.tool_name, d.reason, d.blocked_path]);
          })));
        }
        if (this.codex && e.is_error && /codex login|not logged in|401 unauthorized|authentication required/i.test(e.result)) {
          this.setBusy(false);
          this.codexState('login', e.result);
        } else this.onResult(e);
        this.lastNoticeError = null;
        break;
      case 'system':
        if (e.subtype === 'init') {
          if (e.permissionMode) this.setMode(e.permissionMode);
          if (Array.isArray(e.slash_commands) && !this.commands.length) this.commands = e.slash_commands.map(function (n) { return { name: n }; });
          if (e.model) this.modelName = e.model;
          this.updateWelcome();
          if (this.codex && e.model) { this.model = e.model; this.setModelValue(e.model); }
        } else if (/^task_(started|progress|notification)$/.test(e.subtype || '')) {
          this.onTask(e);
        } else if (e.subtype === 'api_retry') {
          this.notice('API retry', noticeText([e.attempt ? 'Attempt ' + e.attempt + (e.max_retries ? ' of ' + e.max_retries : '') : '',
            e.retry_delay_ms != null ? 'Retry in ' + e.retry_delay_ms + ' ms' : '',
            e.error_status ? 'HTTP ' + e.error_status : '', e.error, e.message]));
        } else if (/warning|safety|safeguard|policy|sandbox|denied|blocked|api_error/i.test(e.subtype || '')) {
          this.notice(e.subtype.replace(/_/g, ' '), noticeText([e.message, e.text, e.reason, e.error,
            e.error && e.error.message, e.blocked_path, e.details]));
        } else if (e.subtype === 'compact_boundary') {
          this.system('— conversation compacted —', 'mark');
        }
        break;
      case 'control_request': this.onPermission(e); break;
      case 'control_cancel_request': this.closePerm(e.request_id, 'cancelled'); break;
      case '_perm_done':
        this.closePerm(e.request_id, e.answers
          ? '✓ answered: ' + Object.keys(e.answers).map(function (k) { return e.answers[k]; }).join(' · ')
          : e.allow ? (e.always ? '✓ allowed (always)' : '✓ allowed') : '✗ denied' + (e.message ? ': ' + e.message : ''));
        break;
      case '_context': if (e.used > 0) this.setCtx(e.used, e.limit); break;
      case '_codex_queue': this.queueState(e); break;
      case '_codex_limits': if (!this.replaying && (!e.at || Date.now() - e.at * 1000 < 60000)) this.showLimits(e.limits); break;
      case '_file_changes': this.recordCodexChanges(e.changes); break;
      case '_turn_diff': this.turnDiff = e.diff || ''; this.diffCut = e.truncated; break;
      case '_codex_skills': this.applyInit({ commands: e.commands }); break;
      case '_codex_archived':
        if (!this.replaying && e.id === this.sessionId) SW.closeTab(this);
        break;
      case '_codex_fork':
        if (!this.replaying && e.id) SW.openSession({ kind: 'chat', project: this.info.spec.project,
          agent: this.agent, dev: this.info.spec.dev, resume: e.id });
        break;
      case '_codex_child':
        if (!this.codexChildren) this.codexChildren = new Map();
        var prev = this.codexChildren.get(e.id) || {};
        this.codexChildren.set(e.id, { id: e.id, parent: e.parent, status: e.status,
          prompt: e.prompt || prev.prompt, message: e.message || prev.message });
        this.treeEl.classList.remove('hidden');
        this.treeEl.textContent = '↳ ' + this.codexChildren.size;
        break;
      case '_codex_setup': this.codexState(e.issue, e.text); break;
      case '_init':
        if (this.codex) this.codexState('ready');
        this.applyInit(e.info || {});
        if (this.codex && !this.replaying && this.stateSeen) {
          this.tryStarter();
          this.sendQueued();
        }
        break;
      case '_watch': this.setWatch(e); break;
      case '_mode': this.setMode(e.mode); break;
      case '_pc':                          // the computer of this chat (computers.js ⚒ chip)
        if (this.info && this.info.spec) { if (e.pc) this.info.spec.pc = e.pc; else delete this.info.spec.pc; }
        if (window.SWComputers) {
          if (!this.replaying && this.info && this.info.spec) SWComputers.picked(this.info.spec.relay, e.pc);
          SWComputers.decorate();
        }
        break;
      case '_model': this.model = e.model || (this.agent ? '' : 'opus'); this.setModelValue(this.model); if (!this.replaying) this.system('model: ' + modelLabel(this.modelSel, this.model)); break;
      case '_effort': this.effort = e.effort; this.effortSel.value = e.effort; this.paintOpts(); if (!this.replaying) this.system('effort: ' + e.effort); break;
      case '_stderr': this.stderr.push(e.text); if (this.stderr.length > 200) this.stderr.shift(); break;
      case '_error':
        if (this.codex && /codex login|not logged in/i.test(e.text)) this.codexState('login', e.text);
        else if (this.codex && this.setupState === 'checking') this.codexState('connection', e.text);
        else this.system(e.text, 'err');
        break;
      case '_bridge_note': this.system(e.text, e.err ? 'err' : ''); break;
      case '_restart': if (this.codex) { this.codexState('checking'); break; } this.system('— restarted —', 'mark'); break;
      case '_autocompact': this.system(e.working ? '— ' + e.k + 'k tokens: compacting now, while it is cheap —' : '— quiet ' + e.min + ' min with ' + e.k + 'k tokens: compacting before the cache expires —', 'mark'); break;
      case '_reattached': this.system(e.busy ? '— ' + this.who + ' kept working on the server; following it again —' : '— reconnected to the same ' + this.who + ' —', 'mark'); break;
      case '_reconnect':
        if (this.replaying) break;
        this.system('Connection to the server lost — ' + this.who + ' keeps working there. Reconnecting…', 'mark');
        this.setPhase('work', 'reconnecting to ' + this.who + ' on the server…');
        break;
      case '_reconnected':
        if (this.replaying) break;
        this.system(e.running ? 'Reconnected — picked up where it was' : 'Reconnected', 'mark');
        if (/^reconnecting/.test(this.phaseText || '')) this.setPhase(this.busy ? 'work' : 'idle', this.busy ? 'working…' : 'ready');
        break;
      case '_exit':
        this.alive = false;
        this.clearAgents(true);
        this.setBusy(false);
        if (this.codex && this.setupCard) break;
        if (this.codex && this.setupState === 'checking') {
          this.codexState('connection', this.stderr.slice(-3).join('\n') || 'Codex stopped before it was ready. Check the CLI and project folder.');
          break;
        }
        if (e.code !== 0 && e.code !== null) {
          var box = this.system((this.who || 'Claude') + ' stopped (exit ' + e.code + '). Your next message starts it again and continues the conversation.', 'err');
          if (this.stderr.length) box.append(h('details', null, h('summary', null, 'details'), preBox(this.stderr.slice(-40).join('\n'))));
          if (e.code === 96) box.append(h('div', null, 'This project lives on your computer and the server cannot reach its folder: the link dropped, or the computer is off, asleep or not connected. Make sure Simab Workspace is open there and connected (⚙ → Computers), then send again.'));
          if (e.code === 97) box.append(h('div', null, 'The project folder was not found on the server.'));
          if (e.code === 98) box.append(h('div', null, 'This project lives on your computer and it is not connected: open Simab Workspace there (⚙ → Computers → Connect this computer).'));
        }
        break;
      default: break;
    }
  };

  P.onStream = function (e) {
    var ev = e.event || {};
    if (e.parent_tool_use_id) return;
    if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason === 'refusal' && !this.refusalShown) {
      this.notice('Response declined', 'refusal');
      this.refusalShown = true;
    }
    if (ev.type === 'message_start') {
      this.draft = { id: ev.message && ev.message.id, blocks: {} };
      this.setBusy(true);
      return;
    }
    if (!this.draft) return;
    if (ev.type === 'content_block_start') {
      var cb = ev.content_block || {};
      var g = this.msgGroup(this.draft.id);
      var el;
      if (cb.type === 'text') el = h('div', { class: 'live-text', dir: 'auto' });
      else if (cb.type === 'thinking') el = h('details', { class: 'thinking live', open: true }, h('summary', null, 'thinking…'), h('div', { class: 'think-body', dir: 'auto' }));
      else if (cb.type === 'tool_use') el = h('div', { class: 'tool-card pending' }, h('div', { class: 'tool-head' }, h('span', { class: 'tname' }, TOOL_FA[pcTool(cb.name)] || pcTool(cb.name)), h('i', { class: 'spin' })));
      if (el) { el.dataset.draft = '1'; el.dataset.type = cb.type; el._pending = ''; g.append(el); this.draft.blocks[ev.index] = { el: el, type: cb.type, done: false }; this.scrollEnd(); }
    } else if (ev.type === 'content_block_delta') {
      var b = this.draft.blocks[ev.index];
      if (!b) return;
      var d = ev.delta || {};
      if (d.type === 'text_delta') { this.liveMarkdown(b.el, d.text); this.turnText = true; }
      else if (d.type === 'thinking_delta') { b.el.lastChild.append(d.thinking); this.scrollEnd(); }
    } else if (ev.type === 'content_block_stop') {
      var bb = this.draft.blocks[ev.index];
      if (bb) bb.done = true;
    }
  };

  P.msgGroup = function (id) {
    var g = id && this.groups[id];
    if (!g) {
      g = h('div', { class: 'amsg' });
      if (id) this.groups[id] = g;
      this.add(g);
    }
    return g;
  };

  // Typewriter: deltas arrive in bursts; reveal them smoothly so the answer is
  // visibly written live. When the block is final it becomes markdown in place.
  P.type = function (el, text) {
    el._pending = (el._pending || '') + text;
    if (window.SWChat.instant) { this.flushTyping(el); return; }
    if (el._timer) return;
    var self = this;
    (function step() {
      var p = el._pending;
      if (!p) { el._timer = null; if (el._onDone) { var f = el._onDone; el._onDone = null; f(); } return; }
      var n = Math.max(2, Math.ceil(p.length / 8));
      el.append(p.slice(0, n));
      el._pending = p.slice(n);
      self.scrollEnd();
      el._timer = setTimeout(step, document.hidden ? 0 : 16);
    })();
  };

  P.flushTyping = function (el) {
    if (el._pending) { el.append(el._pending); el._pending = ''; }
    if (el._timer) { clearTimeout(el._timer); el._timer = null; }
    if (el._mdTimer) {
      clearTimeout(el._mdTimer); el._mdTimer = null;
      if (el._fullText !== undefined) el.replaceChildren(markdown(el._fullText, this));
    }
    if (el._onDone) { var f = el._onDone; el._onDone = null; f(); }
    this.scrollEnd();
  };

  // Stream text as markdown incrementally: re-render every 80 ms so headings, bold etc.
  // appear in formatted form while typing, not all at once at the end.
  P.liveMarkdown = function (el, text) {
    el._fullText = (el._fullText || '') + text;
    var self = this;
    if (window.SWChat.instant) {
      el.replaceChildren(markdown(el._fullText, self));
      self.scrollEnd();
      return;
    }
    if (el._mdTimer) return;
    el._mdTimer = setTimeout(function () {
      el._mdTimer = null;
      el.replaceChildren(markdown(el._fullText, self));
      self.scrollEnd();
      if (el._onDone) { var f = el._onDone; el._onDone = null; f(); }
    }, 80);
  };

  // the oldest live draft of this message and block type that has no final yet
  P.takeDraft = function (id, type) {
    var g = this.groups[id];
    if (!g) return null;
    var d = g.querySelectorAll('[data-draft]').find
      ? g.querySelectorAll('[data-draft]').find(function (x) { return x.dataset.type === type && !x.dataset.final; })
      : Array.prototype.find.call(g.querySelectorAll('[data-draft]'), function (x) { return x.dataset.type === type && !x.dataset.final; });
    if (d) d.dataset.final = '1';
    return d || null;
  };

  P.renderBlock = function (b) {
    if (b.type === 'text') {
      if (!b.text || !b.text.trim()) return null;
      this.turnText = true;
      (this.turnSpeech = this.turnSpeech || []).push(b.text);
      var md = markdown(b.text, this);
      md._md = b.text;                                   // "Read aloud" reads the words, not the layout
      return md;
    }
    if (b.type === 'thinking') return b.thinking && b.thinking.trim() ? h('details', { class: 'thinking' }, h('summary', null, 'thought'), h('div', { class: 'think-body', dir: 'auto' }, b.thinking)) : null;
    if (b.type === 'tool_use') return this.toolCard(b);
    return null;
  };

  P.onAssistant = function (e) {
    var self = this;
    var msg = e.message || {};
    if (msg.stop_reason === 'refusal' && !this.refusalShown) {
      this.notice('Response declined', 'refusal');
      this.refusalShown = true;
    }
    (msg.content || []).forEach(function (b) {
      var f = b.type === 'tool_use' && b.input && (b.input.file_path || b.input.notebook_path);
      if (typeof f === 'string' && f[0] === '/') self.usedFiles[f] = 1;
    });
    if (e.parent_tool_use_id) { this.subagent(e.parent_tool_use_id, msg); return; }
    var ctx = ctxTokens(msg.usage);
    if (ctx) this.setCtx(ctx, msg.usage.context_window || this.ctxLimit);
    // Claude's own "API Error: …" stand-in answer: the result line under it says it once, with a hint and Retry
    if (msg.model === '<synthetic>' && (msg.content || []).some(function (b) { return b.type === 'text' && /^API Error/.test(b.text || ''); })) {
      (msg.content || []).forEach(function (b) { var d = self.takeDraft(msg.id, b.type); if (d) d.remove(); });
      return;
    }
    var g = this.msgGroup(msg.id);
    (msg.content || []).forEach(function (b) {
      var final = self.renderBlock(b);
      var draft = self.takeDraft(msg.id, b.type);
      var put = function () { if (final) { if (draft && draft.parentNode) draft.replaceWith(final); else g.append(final); } else if (draft) draft.remove(); self.scrollEnd(); };
      if (draft && (draft._pending || draft._timer || draft._mdTimer)) draft._onDone = put;     // finish typing first
      else put();
      self.collectActivity(final);
    });
    if (this.codex && !this.replaying && !this.watching && !Object.keys(this.perms).length) {
      if (this.codexChoices((msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n'))) this.liveChoices = true;
    }
    if (msg.model && !this.replaying) this.modelName = msg.model;
    this.scrollEnd();
  };

  // a tiny PC / server tag on Bash cards of a chat whose work runs on the user's computer (computers.js)
  P.whereTag = function (name, input) {
    if (name !== 'Bash' || !window.SWComputers || !SWComputers.bashWhere) return null;
    var w = SWComputers.bashWhere(this, (input || {}).command);
    return w ? h('span', { class: 'where-tag ' + w, title: w === 'pc' ? 'Ran on your computer' : 'Ran on the server' }, w === 'pc' ? 'PC' : 'server') : null;
  };

  P.toolCard = function (b) {
    var self = this;
    var name = pcTool(b.name || '?');
    var detail = toolDetail(this, name, b.input);
    var body = h('div', { class: 'tool-body' }, detail);
    var resBox = h('div', { class: 'tool-result hidden' });
    var status = h('i', { class: 'spin' });
    var open = name === 'Edit' || name === 'MultiEdit' || name === 'Write' || name === 'TodoWrite';
    var card = h('div', { class: 'tool-card t-' + name + (open ? ' open' : '') },
      h('div', { class: 'tool-head', onclick: function () { card.classList.toggle('open'); } },
        h('span', { class: 'tname' }, TOOL_FA[name] || name), this.whereTag(name, b.input), h('span', { class: 'tsum' }, toolSummary(this, name, b.input)), status),
      body, resBox);
    card._status = status;
    card._res = resBox;
    card._sub = null;
    this.cards[b.id] = card;
    if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) && b.input) {      // remembered for "N files changed" after the turn
      var fp = b.input.file_path || b.input.notebook_path;
      if (typeof fp === 'string' && fp && (!this.codex || !b.input.changes && (b.input.old_string != null || b.input.new_string != null || b.input.content != null))) {
        card._file = fp; card._input = b.input;
        if (!this.codex) this.turnFiles[fp] = (this.turnFiles[fp] || 0) + 1;
      }
    }
    if ((name === 'Task' || name === 'Agent') && !this.replaying) {
      var inp = b.input || {};
      this.agents[b.id] = { title: inp.description || inp.subagent_type || 'agent', type: inp.subagent_type || 'agent',
        start: Date.now(), last: 'starting…', steps: 0, card: card };
      this.renderAgents();
    }
    if (name === 'TodoWrite') this.todos = b.input && b.input.todos;
    if (name === 'Skill') this.lastSkill = card;
    card._name = name;
    void self;
    return card;
  };

  P.subagent = function (parentId, msg) {
    var ag = this.agents[parentId];
    if (ag) {
      var self0 = this;
      (msg.content || []).forEach(function (b) {
        if (b.type === 'tool_use') { ag.steps++; ag.last = pcTool(b.name) + toolHint(self0, b.input); }
        else if (b.type === 'text' && b.text && b.text.trim()) ag.last = b.text.trim().split('\n')[0].slice(0, 90);
      });
      this.renderAgents();
    }
    var card = this.cards[parentId];
    if (!card) return;
    if (!card._sub) { card._sub = h('div', { class: 'subagent' }); card.querySelector('.tool-body').append(card._sub); }
    var self = this;
    (msg.content || []).forEach(function (b) {
      if (b.type === 'tool_use') card._sub.append(h('div', { class: 'subline' }, '↳ ', h('b', null, TOOL_FA[pcTool(b.name)] || pcTool(b.name)), ' ', toolSummary(self, pcTool(b.name), b.input)));
      else if (b.type === 'text' && b.text.trim()) card._sub.append(h('div', { class: 'subline', dir: 'auto' }, b.text.slice(0, 300)));
    });
  };

  P.steerButton = function (bubble, key) {
    if (!this.codex || !key) return;
    var self = this;
    var btn = h('button', { class: 'btn sm steer', title: 'Send into the current Codex turn instead of waiting',
      onclick: function () {
        if (self.send({ t: 'steer', key: key })) { edit.disabled = btn.disabled = drop.disabled = true; btn.textContent = 'Steering…'; }
      } }, '↪ Steer');
    var drop = h('button', { class: 'btn sm', title: 'Remove from queue', 'aria-label': 'Remove from queue',
      onclick: function () {
        if (self.send({ t: 'drop_queued', key: key })) btn.disabled = drop.disabled = true;
      } }, '×');
    var body = bubble.querySelector('.ubody');
    var edit = h('button', { class: 'btn sm', onclick: function () {
      var field = row.querySelector('textarea');
      if (!field) {
        field = h('textarea', { dir: 'auto', 'aria-label': 'Queued message' });
        field.value = body.textContent;
        row.append(field);
        edit.textContent = 'Save';
        btn.disabled = true;
        field.focus();
      } else if (field.value.trim() && self.send({ t: 'edit_queued', key: key, text: field.value })) {
        edit.disabled = true;
      }
    } }, 'Edit');
    var row = h('div', { class: 'qlabel steer-row', dir: 'ltr' }, 'Queued', btn, body && body.textContent ? edit : null, drop);
    row.controls = { btn, edit, drop, body };
    if (bubble.parentNode !== this.queueEl) this.queueEl.append(bubble);
    bubble.append(row);
    if (!this.steerRows) this.steerRows = new Map();
    this.steerRows.set(key, row);
    return true;
  };

  P.queueState = function (e) {
    var row = this.steerRows && this.steerRows.get(e.key);
    if (!row) return;
    if (e.state === 'edited') {
      var c = row.controls;
      c.body.textContent = e.text;
      var field = row.querySelector('textarea');
      if (field) field.remove();
      c.edit.textContent = 'Edit';
      c.edit.disabled = c.btn.disabled = false;
      return;
    }
    if (e.state === 'queued') {
      var btn = row.querySelector('button');
      row.controls.edit.disabled = row.controls.drop.disabled = btn.disabled = false;
      btn.textContent = '↪ Steer';
      if (!this.replaying) toast('Could not steer. Message is still queued.', 'warn');
      return;
    }
    this.steerRows.delete(e.key);
    var bubble = row.parentNode;
    bubble.remove();
    if (e.state === 'removed') return;
    this.closePerm('codex-text', 'Closed');
    this.add(bubble);
    this.lastUser = bubble;
    if (e.state === 'started') row.remove();
    else if (e.state === 'steered') row.textContent = '↪ Steered';
    else row.textContent = 'Delivery unconfirmed · Check the conversation before resending';
  };

  P.onUser = function (e) {
    var self = this;
    if (e.parent_tool_use_id) return;
    var msg = e.message || {};
    var c = msg.content;
    if (typeof c === 'string') c = [{ type: 'text', text: c }];
    var texts = [], images = 0, srcs = [];
    (c || []).forEach(function (b) {
      if (b.type === 'tool_result') {
        var ag = self.agents[b.tool_use_id];
        if (ag && ((e.tool_use_result || {}).isAsync || /^Async agent launched/.test(resultText(b.content) || ''))) {
          ag.bg = true; if (ag.last === 'starting…') ag.last = 'working in the background'; self.renderAgents();
        } else if (ag) { delete self.agents[b.tool_use_id]; self.renderAgents(); }
        var card = self.cards[b.tool_use_id];
        if (!card) return;
        if (card._name === 'mcp__chats__start_chat' && !b.is_error) {
          if (self.replaying) self.showKids(); else self.openSpawned(resultText(b.content));   // replay: list only, no tabs again
        } else if (/^mcp__chats__/.test(card._name) && self.hasKids) self.refreshKids();
        // Native fileChange results can carry the final patches even on old relays.
        if (self.codex && card._name === 'Edit' && typeof b.content === 'string' && b.content[0] === '[') {
          var changes;
          try { changes = JSON.parse(b.content); } catch (_) { changes = null; }
          if (Array.isArray(changes) && changes.length && changes.every(function (c) { return c && typeof c.path === 'string' && typeof c.diff === 'string'; })) {
            card.querySelector('.tsum').textContent = changes.map(function (c) { return relPath(self, c.path); }).join(', ');
            card.querySelector('.tool-body').replaceChildren.apply(card.querySelector('.tool-body'), toolDetail(self, 'Edit', { changes: changes }));
            card._file = null;
          }
        }
        self.recordEdit(card, e.tool_use_result, b.is_error);
        if (b.is_error && card._run) card._run.box.open = true;
        card.classList.remove('pending');
        card._status.className = b.is_error ? 'st err' : 'st ok';
        card._status.textContent = b.is_error ? '✗' : '✓';
        var txt = resultText(b.content);
        if (b.is_error) card.classList.add('error', 'open');
        if (txt && txt.trim()) {
          card._res.classList.remove('hidden');
          card._res.replaceChildren(h('details', b.is_error ? { open: true } : null, h('summary', null, b.is_error ? 'error' : 'output'), preBox(txt, b.is_error ? 'err' : '')));
        }
      } else if (b.type === 'text') {
        var t = stripReminders(b.text);
        if (t && !/^<(command-|local-command|bash-|user-memory)/.test(t)) texts.push(t);
      } else if (b.type === 'image') {
        images++;
        var src = b.source || {};
        if (src.type === 'base64' && src.data) srcs.push('data:' + (src.media_type || 'image/png') + ';base64,' + src.data);
      }
    });
    // not typed by the user: an agent's report, a skill's instructions, a system note —
    // shown folded into the card it belongs to, opened with a click (like a command's output)
    if (texts.length && this.isSynthetic(e, texts.join('\n\n'))) {
      this.attachSynthetic(e, texts.join('\n\n'));
      return;
    }
    if (texts.length || images) {
      if (!e.queueKey) this.closePerm('codex-text', 'Closed');
      this.activityRun = null;
      this.turnText = false;
      this.turnSpeech = [];
      var echo = this.echoes && this.echoes[0];
      if (echo && !this.replaying && (e.isReplay || echo.text === texts.join('\n\n').trim())) {   // the message we already showed
        this.echoes.shift();
        echo.el.classList.remove('pending', 'queued');
        var ql = echo.el.querySelector('.qlabel');
        if (ql) ql.remove();
        this.steerButton(echo.el, e.queueKey);
        return;
      }
      var said = window.SWTranslate && window.SWTranslate.original ? window.SWTranslate.original(texts.join('\n\n').trim()) : '';
      var bubble = h('div', { class: 'umsg' }, h('div', { class: 'ubody', dir: 'auto' }, texts.join('\n\n')),
        said ? h('div', { class: 'ufa', dir: 'auto', title: 'What you wrote' }, said) : null,
        srcs.length ? thumbs(srcs) : images ? h('div', { class: 'uimg' }, images + (images === 1 ? ' image' : ' images')) : null);
      if (this.steerButton(bubble, e.queueKey)) return;
      this.add(bubble);
      this.lastUser = bubble;
      if (!this.replaying) { this.stick = true; this.scrollEnd(); }
    }
  };

  var AGENT_RE = /^\s*(?:Another Claude session sent a message:\s*)?<agent-message\b[^>]*?(?:from="([^"]*)")?[^>]*>/;
  var SKILL_RE = /^\s*Base directory for this skill:/;
  P.isSynthetic = function (e, text) {
    return e.isSynthetic === true || e.isMeta === true || !!(e.origin && e.origin.kind && e.origin.kind !== 'human')
      || AGENT_RE.test(text) || SKILL_RE.test(text);
  };

  function foldBox(label, text, md) {
    return h('details', { class: 'fold' }, h('summary', null, label),
      md ? h('div', { class: 'fold-md', dir: 'auto' }, markdown(text)) : preBox(text));
  }

  P.attachSynthetic = function (e, text) {
    var self = this, m = text.match(AGENT_RE);
    if (m) {
      var id = (e.origin && e.origin.from) || m[1] || '';
      var who = (e.origin && e.origin.name) || 'agent';
      var body = text.replace(AGENT_RE, '').replace(/<\/agent-message>\s*$/, '').trim();
      var at = body.indexOf('The report follows:');
      if (at >= 0) body = body.slice(at + 'The report follows:'.length).replace(/^\s*\n/, '');
      body = body.replace(/^ {2}/gm, '');                     // the harness indents every line of the report
      // the Agent card that started it: its launch result names the agent id
      var card = null;
      Object.keys(this.cards).forEach(function (k) {
        var c = self.cards[k];
        if (!card && (c._name === 'Agent' || c._name === 'Task') && id && c._res && c._res.textContent.indexOf(id) >= 0) card = c;
      });
      if (card) {
        card._status.className = 'st ok';
        card._status.textContent = '✓';
        card._res.classList.remove('hidden');
        card._res.append(foldBox('report', body, true));
        return;
      }
      this.add(this.foldCard('Agent', 'report · ' + who, foldBox('report', body, true)));
      return;
    }
    if (SKILL_RE.test(text) && this.lastSkill && !this.lastSkill._skillText) {
      this.lastSkill._skillText = true;
      this.lastSkill._res.classList.remove('hidden');
      this.lastSkill._res.append(foldBox('skill instructions', text, true));
      return;
    }
    var first = text.split('\n')[0].slice(0, 90);
    this.add(this.foldCard(SKILL_RE.test(text) ? 'Skill' : 'Note', SKILL_RE.test(text) ? 'instructions' : first, foldBox('full text', text, true)));
  };

  // a closed card like a tool's, for text Claude Code adds by itself
  P.foldCard = function (name, summary, content) {
    var card = h('div', { class: 'tool-card t-' + name + ' synthetic' },
      h('div', { class: 'tool-head', onclick: function () { card.classList.toggle('open'); } },
        h('span', { class: 'tname' }, name), h('span', { class: 'tsum', dir: 'auto' }, summary), h('i', { class: 'st ok' }, '✓')),
      h('div', { class: 'tool-body' }, content));
    return card;
  };

  // Local only chat: its connections to the user's computer, its own measured round trip, and a colour
  // (green fast < 150 ms, yellow slow < 400 ms, red bad / offline). Before its first ping: the link's.
  P.paintLink = function (n) {
    var el = this.linkEl, p = SW.project((this.info.spec || {}).project);
    if (!el) return;
    var show = !!(n && p && p.localOnly);
    el.classList.toggle('hidden', !show);
    if (!show) return;
    // is the computer the project lives on connected? (the web version only knows it from the server)
    var bs = window.SWComputers && SWComputers.buildState ? SWComputers.buildState(p.name) : null;
    var up = n.state === 'connected' && !(bs && bs.on === 'local' && !bs.ok);
    var me = (n.chats || {})[(this.info.spec || {}).relay] || { n: 0, rtt: null };
    var rtt = !up ? null : me.rtt != null ? me.rtt : n.rtt != null ? Math.round(n.rtt) : null;
    var q = !up ? 'off' : rtt == null ? 'wait' : rtt < 150 ? 'fast' : rtt < 400 ? 'slow' : 'bad';
    var word = { off: 'offline', wait: 'checking', fast: 'fast', slow: 'slow', bad: 'bad' }[q];
    el.className = 'chat-link q-' + q;
    el.replaceChildren(h('i', { class: 'dot' }), h('span', null,
      me.n + (me.n === 1 ? ' conn' : ' conns') + (rtt != null ? ' · ' + rtt + ' ms' : '') + ' · ' + word));
    el.title = q === 'off' ? 'Your computer is not connected — this chat cannot reach the project files'
      : 'Connections of this chat to your computer: ' + me.n + ' (opens with the first file tool, stays open)\n'
        + 'Round trip: ' + (rtt == null ? 'not measured yet' : rtt + ' ms' + (me.rtt != null ? ' (this chat)' : ' (the link)'))
        + '\nGreen < 150 ms · yellow < 400 ms · red slower';
  };

  P.onResult = function (e) {
    var self = this;
    this.clearAgents();
    if (!this.replaying && !(this.echoes || []).length) this.setPhase('idle', e.is_error || (e.subtype && e.subtype !== 'success') ? 'stopped' : 'ready');
    Array.prototype.forEach.call(this.msgs.querySelectorAll('[data-draft]'), function (el) { self.flushTyping(el); });
    this.setBusy(false);
    this.draft = null;
    if (!this.turnText && e.result && typeof e.result === 'string' && e.result.trim() && !e.is_error) {
      this.add(h('div', { class: 'amsg' }, markdown(e.result, this)));     // safety net: always show the answer
      this.turnSpeech = [e.result];
    }
    this.turnText = false;
    var lastReply = (this.turnSpeech || []).slice(-1)[0];
    var speech = (this.turnSpeech || []).join('\n\n');
    this.turnSpeech = [];
    if (speech.trim()) this.lastSpeech = speech;
    var parts = [];
    // the model's share (duration_api_ms) next to the whole: the rest is tools, the link, start-up
    if (e.duration_ms) parts.push((e.duration_ms / 1000).toFixed(1) + 's' + (e.duration_api_ms > 0
      ? ' (model ' + (Math.min(e.duration_api_ms, e.duration_ms) / 1000).toFixed(1) + 's)' : ''));
    if (e.num_turns) parts.push(e.num_turns + (e.num_turns === 1 ? ' turn' : ' turns'));
    if (typeof e.total_cost_usd === 'number') parts.push('$' + e.total_cost_usd.toFixed(3));
    if (e.codex_usage) {
      var u = e.codex_usage;
      parts.push(fmtTok(u.input) + ' in (' + fmtTok(u.cached) + ' cached)', fmtTok(u.output) + ' out',
        u.usd == null ? 'Price unavailable' : '≈$' + u.usd.toFixed(4) + ' API');
    }
    if (this.ctxTok) parts.push(fmtTok(this.ctxTok) + ' context');
    var err = e.is_error || (e.subtype && e.subtype !== 'success');
    var line = this.add(h('div', { class: 'result-line' + (err ? ' err' : '') }, (err ? '✗ ' : '✓ ') + parts.join(' · ')));
    if (this.handoffWait && !this.replaying) this.finishHandoff(err ? '' : (typeof e.result === 'string' ? e.result : speech));
    else if (!err && !this.replaying) this.suggestFresh(line);
    if (speech.trim() && window.SWSound && window.speechSynthesis) line.append(this.readBtn(speech));
    if (err && e.result) {
      var hint = !this.agent && apiErrorHint(String(e.result));
      if (this.lastNoticeError !== e.result) line.append(noticeBody(String(e.result)));
      if (hint) line.append(h('div', { class: 'rl-hint' }, hint));
      var again = (this.history || [])[this.history.length - 1];
      if (hint && again && !this.replaying) {
        var rb = h('button', { class: 'rl-retry', title: 'Send your last message again' }, '↻ Retry');
        rb.onclick = function () { rb.remove(); self.resend(again); };
        line.append(rb);
      }
    }
    this.activityRun = null;
    var modelUse = e.modelUsage && e.modelUsage[this.modelName];
    if (!modelUse && e.modelUsage && Object.keys(e.modelUsage).length === 1) modelUse = Object.values(e.modelUsage)[0];
    if (modelUse && modelUse.contextWindow && this.ctxTok) this.setCtx(this.ctxTok, modelUse.contextWindow);
    if (!this.replaying) {
      this.floatResult = { at: Date.now(), error: !!err,
        summary: String(err ? e.result || 'Error' : lastReply || '').replace(/\s+/g, ' ').slice(0, 140) };
      if (!this.inView()) this.floatUnread = (this.floatUnread || 0) + 1;
    }
    this.turnFilesLine();
    if (!Object.keys(this.perms).length) this.el.classList.remove('bell');      // nothing waits for you any more
    var liveChoices = this.liveChoices;
    this.liveChoices = false;
    if (!liveChoices && this.codex && !err && !this.replaying && !this.watching && !(this.echoes || []).length &&
        !Object.keys(this.perms).length && lastReply && this.codexChoices(lastReply)) return;
    if (this.mark('done')) {
      var self = this;
      toast((this.who || 'Claude') + ' finished in ' + this.info.title, err ? 'err' : 'ok', { onclick: function () { SW.activate(self); } });
      SW.notify((this.who || 'Claude') + ' finished', this.info.title);
      if (SW.sound) SW.sound(err ? 'error' : 'done', this);
    }
  };

  // a short plain reason for Claude's "API Error: …" — whose link broke and what to do
  function apiErrorHint(t) {
    if (!/^API Error/.test(t)) return '';
    if (/EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|Can't reach|Connection error|fetch failed|socket hang up/i.test(t))
      return 'The server could not reach Claude (its internet or DNS, not your computer). Claude retried for a while, then gave up. Nothing was lost — Retry when it is back.';
    if (/overloaded|529/i.test(t)) return 'Claude is overloaded right now. Nothing was lost — Retry in a minute.';
    if (/rate.?limit|429/i.test(t)) return 'Usage limit reached. Retry after it resets.';
    if (/401|403|auth|log ?in/i.test(t)) return 'Claude on the server is not logged in — run "claude" in a terminal there and log in, then Retry.';
    if (/5\d\d|timeout|timed out/i.test(t)) return 'Claude\'s service had a problem. Nothing was lost — Retry.';
    return '';
  }
  P.apiErrorHint = apiErrorHint;

  // send a message again (Retry after an API error); what you were typing stays in the box
  P.resend = function (text) {
    var keep = this.ta.value, att = this.attachments;
    this.attachments = [];
    this.ta.value = text;
    this.submit();
    if (this.ta.value !== text || keep) this.ta.value = keep;   // not sent (offline) and box was empty: your text waits there
    this.attachments = att;
    this.renderAttach();
  };

  // ▶ read: Claude's answer of this turn read aloud (text to speech); again = stop
  P.readBtn = function (text) {
    var self = this;
    var btn = h('button', { class: 'rl-read', title: 'Read the answer aloud' }, '▶ read');
    btn.onclick = function () { self.readAloud(text, btn); };
    return btn;
  };
  P.readAloud = function (text, btn) {
    var S = window.SWSound;
    if (!S) return;
    if (btn && btn.classList.contains('on')) { S.stopReading(); return; }
    var started = S.read(text, function () { if (btn) { btn.classList.remove('on'); btn.textContent = '▶ read'; } },
      function (kind, msg) {
        toast(kind === 'installing' ? 'Installing the Persian voice on the server (a few minutes) — this device\'s voice for now'
          : 'Persian voice on the server: ' + msg, 'warn');
      });
    if (started === false) { toast('This browser cannot read aloud', 'warn'); return; }
    if (btn && started.length) { btn.classList.add('on'); btn.textContent = '■ stop'; }
    if (started.length && S.langOf(text) === 'fa' && !S.hasVoice('fa') && !S.serverEngine() && !this.faVoiceWarned) {
      this.faVoiceWarned = true;
      toast('No Persian voice on this device — the browser may read it badly', 'warn');
    }
  };

  // the words of the message under the pointer (the text blocks of that Claude message)
  P.speechAt = function (target) {
    var g = target;
    while (g && !(g.classList && g.classList.contains('amsg'))) g = g.parentNode;
    if (!g) return '';
    return Array.prototype.map.call(g.children, function (c) { return c._md || (c.classList.contains('md') ? c.textContent : ''); })
      .filter(Boolean).join('\n\n');
  };

  // the files Claude wrote in this turn, with a link to review them in the Changes tab
  P.turnFilesLine = function () {
    var files = Object.keys(this.turnFiles || {});
    var diff = this.turnDiff || this.turnPatches.join('\n'), cut = this.diffCut;
    this.turnFiles = Object.create(null); this.turnPatches = []; this.turnDiff = ''; this.diffCut = false;
    if (!files.length && diff) files = Array.from(new Set(Array.from(diff.matchAll(/^diff --git a\/.*? b\/(.+)$/gm), function (m) { return m[1]; })));
    if (!files.length && !diff) return;
    if (!this.replaying || !this.floatChanges) this.floatChanges = { files: files, diff: diff, cut: cut };
    var plus = 0, minus = 0;
    diff.split('\n').forEach(function (l) {
      if (l.startsWith('+') && !l.startsWith('+++ ')) plus++;
      if (l.startsWith('-') && !l.startsWith('--- ')) minus++;
    });
    var self = this, project = this.info.spec.project || '';
    var names = files.map(function (f) { return f.slice(f.lastIndexOf('/') + 1); });
    var shown = names.slice(0, 4).map(function (n) { return h('span', { class: 'tf-name' }, n); });
    this.add(h('div', { class: 'turn-files' }, h('span', null, !files.length ? 'Changes' : files.length === 1 ? '1 file changed:' : files.length + ' files changed:'),
      shown, names.length > 4 ? h('span', null, '+' + (names.length - 4)) : null,
      project ? h('button', { onclick: function () { SW.openSession({ kind: 'changes', project: project, focus: files }); } }, 'Review changes') : null,
      diff ? h('button', { class: 'turn-diff', title: 'Changes reported for this response', onclick: function () {
        SW.openModal({ title: cut ? 'Turn diff (truncated)' : 'Turn diff', size: 'wide', body: SW.diffEl(diff) });
      } }, h('span', { class: 'plus' }, '+' + plus), h('span', { class: 'minus' }, ' −' + minus), cut ? ' · partial' : ' · Diff') : null));
  };

  // ------------------------------------------------------------ permissions
  P.onPermission = function (e) {
    var self = this;
    var req = e.request || {};
    if (req.subtype !== 'can_use_tool') return;
    var name = pcTool(req.tool_name);
    var rid = e.request_id;
    if (name === 'AskUserQuestion') { this.questionCard(rid, req.input || {}); this.alertUser(this.who + ' has a question', 'question'); return; }
    if (name === 'ExitPlanMode') { this.planCard(rid, req.input || {}); this.alertUser('Claude’s plan is ready', 'plan'); return; }
    var reason = h('input', { class: 'inp deny-msg hidden', dir: 'auto', placeholder: 'Why not, or what to do instead (optional)' });
    var actions = h('div', { class: 'perm-actions' },
      h('button', { class: 'btn primary sm', onclick: function () { self.answer(rid, true, false); } }, 'Allow  1'),
      req.permission_suggestions && req.permission_suggestions.length
        ? h('button', { class: 'btn sm', title: 'Do not ask again in this conversation', onclick: function () { self.answer(rid, true, true); } }, 'Always allow  2') : null,
      h('button', { class: 'btn sm danger', onclick: function () {
        if (reason.classList.contains('hidden')) { reason.classList.remove('hidden'); reason.focus(); return; }
        self.answer(rid, false, false, reason.value);
      } }, 'Deny  3'));
    reason.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); self.answer(rid, false, false, reason.value); } });
    var detail = name === 'Permissions' ? noticeBody(JSON.stringify(req.input, null, 2)) : toolDetail(this, name, req.input);
    var card = h('div', { class: 'perm-card' },
      h('div', { class: 'perm-title' }, 'Allow ', h('b', null, TOOL_FA[name] || name), ' ', toolSummary(this, name, req.input)),
      req.input && req.input.network ? noticeBody('Network access\n' + JSON.stringify(req.input.network, null, 2)) : null,
      req.input && req.input.additionalPermissions ? noticeBody('Additional permissions\n' + JSON.stringify(req.input.additionalPermissions, null, 2)) : null,
      name === 'Permissions' ? h('strong', null, 'This turn only') : null,
      req.blocked_path ? noticeBody('Blocked path: ' + req.blocked_path) : null,
      req.message && req.message !== req.decision_reason ? noticeBody(String(req.message)) : null,
      req.decision_reason ? h('div', { class: 'perm-reason', dir: 'auto' }, String(req.decision_reason)) : null,
      h('details', { class: 'perm-review' }, h('summary', null, 'Review full request'), h('div', { class: 'perm-detail' }, detail)),
      actions, reason);
    this.perms[rid] = card;
    this.add(card);
    SW.dockApproval(this, card);
    this.pendingPerm = rid;
    this.stick = true;
    this.scrollEnd();
    if (this.mark('bell')) {
      toast(this.who + ' needs permission in ' + this.info.title, 'warn', { onclick: function () { SW.activate(self); } });
      SW.notify(this.who + ' needs permission', (TOOL_FA[name] || name) + ' — ' + this.info.title);
      if (SW.sound) SW.sound('permission', this);
    }
  };

  P.answer = function (rid, allow, always, message, input, permissions) {
    if (rid === 'codex-text') {
      if (!this.perms[rid] || this.watching) return;
      if (allow) {
        var text = Object.values(input.answers).join('\n');
        var reply = { t: 'send', content: [{ type: 'text', text: text }] };
        if (this.busy) reply.answer = true;
        if (!this.send(reply)) return;
        this.setBusy(true);
        this.setPhase('work', 'sending…');
      }
      this.closePerm(rid, allow ? 'Answered' : 'Skipped');
      return;
    }
    var m = { t: 'perm', id: rid, allow: allow, always: always, message: message || '' };
    if (input) m.input = input;
    if (permissions) m.permissions = permissions;
    this.send(m);
  };

  // a command Claude wants to run on this computer (onpc, computers.js): asked in the chat that runs it,
  // like Claude's own permission cards. answer(v): once | always | hour | deny.
  P.pcAskCard = function (a, answer, modes) {
    var self = this, key = 'pc:' + a.id;
    var left = h('span', { class: 'pc-left' });
    var modeSel = null;
    if (modes && modes.list) {         // the mode of this computer, right here (like the chat's mode chip)
      modeSel = h('select', { class: 'mini-sel pc-mode', title: 'What Claude may run on this computer without asking' },
        modes.list.map(function (m) { return h('option', { value: m[0], title: m[2] }, m[1]); }));
      modeSel.value = modes.value;
      modeSel.addEventListener('change', function () { modes.set(modeSel.value); });
    }
    function b(label, v, cls, tip) { return h('button', { class: 'btn sm' + (cls ? ' ' + cls : ''), title: tip || '', onclick: function () { answer(v); } }, label); }
    var card = h('div', { class: 'perm-card pc-perm' },
      h('div', { class: 'perm-title' }, h('span', { class: 'pc-perm-ic' }, '⌂'), 'Run on ', h('b', null, 'this computer'),
        h('span', { class: 'muted' }, '· ' + a.project)),
      h('pre', { class: 'pc-cmd' }, a.cmd), a.warn ? h('div', { class: 'pc-warn' }, '⚠ ' + a.warn) : null,
      h('div', { class: 'perm-actions' },
        b('Allow once', 'once', 'primary'),
        a.warn ? null : b('Always allow this', 'always', '', 'Never ask again for this exact command in ' + a.project),
        a.warn ? null : b('Allow all 1 hour', 'hour', '', 'Everything in ' + a.project + ' runs without asking for 1 hour'),
        b('Deny', 'deny', 'danger'), modeSel ? h('span', { class: 'pc-mode-l' }, 'mode', modeSel) : null, left));
    this.perms[key] = card;
    this.add(card);
    SW.dockApproval(this, card);
    this.alertUser('Claude wants to run a command on this computer', 'permission');
    if (this.inView() && SW.sound) SW.sound('permission', this);     // in view too: the user asked to hear it
    return { left: left, close: function (text) { self.closePerm(key, text); } };
  };

  // dev servers on the user's computer (onpc --bg, computers.js): ● name :port ↗ ■ above the message box
  P.setDevServers = function (list, act) {
    var key = JSON.stringify((list || []).map(function (x) { return [x.name, x.state, x.urls || x.url, x.code]; }));
    if (key === this.devsKey) return;
    this.devsKey = key;
    var els = (list || []).map(function (x) {
      var urls = x.urls && x.urls.length ? x.urls : x.url ? [x.url] : [];    // every port it serves (API + panel …)
      var run = x.state === 'running';
      var ports = urls.map(function (u) {
        var port = (/:\/\/[^/]*:(\d+)/.exec(u) || [])[1] || (/^https/.test(u) ? '443' : '80');
        return run ? h('a', { class: 'pc-port', href: u, target: '_blank', rel: 'noopener', title: 'Open ' + u }, ':' + port + ' ↗')
          : h('span', { class: 'muted' }, ':' + port);
      });
      return h('span', { class: 'pc-dev-chip ' + (run ? 'on' : 'off'), title: x.cmd + (urls.length ? '\n' + urls.join('\n') : '') + '\nclick: output' },
        [h('i', { class: 'pc-dot ' + (run ? 'on' : 'err') }), h('b', { onclick: function () { act.logs(x); } }, x.name)].concat(ports,
        run ? null : h('span', { class: 'err' }, ' exited ' + (x.code == null ? '' : x.code)),
        h('button', { class: 'icon-btn', title: run ? 'Stop it' : 'Remove', onclick: function () { act.stop(x); } }, run ? '■' : '✕')));
    });
    this.devsEl.classList.toggle('hidden', !els.length);
    this.devsEl.replaceChildren.apply(this.devsEl, els.length ? [h('span', { class: 'muted' }, 'on your computer')].concat(els) : []);
  };

  // Computers (computers.js): where this chat's work runs, shown next to the status
  P.setWhere = function (text, title, cls, onclick) {
    if (!this.whereEl) { this.whereEl = h('span', { class: 'pc-where' }); this.topRight.append(this.whereEl); }   // top right, after the line badge
    this.whereEl.textContent = text || '';
    this.whereEl.title = title || '';
    this.whereEl.onclick = onclick || null;
    this.whereEl.className = 'pc-where' + (cls ? ' ' + cls : '') + (onclick ? ' pick' : '') + (text ? '' : ' hidden');
  };
  // the live output of a command that runs on the user's computer, inside its Bash card
  P.pcRunView = function (run, out, who) {
    var self = this, v = (this.pcRuns = this.pcRuns || {})[run.id];
    if (!v) {
      var cards = Object.keys(this.cards).map(function (k) { return self.cards[k]; })
        .filter(function (c) { return c._name === 'Bash' && c._status && !/\b(ok|err)\b/.test(c._status.className); });   // not finished yet
      var card = cards[cards.length - 1];
      if (!card) return false;
      var head = h('div', { class: 'pc-run-h' }), pre = h('pre', { class: 'pc-out' });
      card.querySelector('.tool-body').append(h('div', { class: 'pc-run-live' }, head, pre));
      card.classList.add('open');
      v = this.pcRuns[run.id] = { head: head, pre: pre };
    }
    var done = run.state === 'done';
    v.head.textContent = '⌂ ' + (done ? (run.code === 0 ? 'ran on ' : 'failed on ') + who + (run.code ? ' · exit ' + run.code : '')
      : run.state === 'running' ? 'running on ' + who + '…' : run.state + ' on ' + who);
    v.head.className = 'pc-run-h ' + (done ? (run.code === 0 ? 'ok' : 'err') : run.state === 'running' ? 'run' : 'err');
    if (typeof out === 'string') {
      var bottom = v.pre.scrollTop + v.pre.clientHeight >= v.pre.scrollHeight - 4;
      v.pre.textContent = out.length > 6000 ? '…' + out.slice(-6000) : out;
      if (bottom) v.pre.scrollTop = v.pre.scrollHeight;
    }
    return true;
  };

  P.alertUser = function (text, kind) {
    this.stick = true;
    this.scrollEnd();
    if (!this.mark('bell')) return;
    var self = this;
    toast(text + ' — «' + this.info.title + '»', 'warn', { onclick: function () { SW.activate(self); } });
    SW.notify(text, this.info.title);
    if (SW.sound && kind) SW.sound(kind, this);
  };

  // Plain choices can arrive mid-turn or in a final reply.
  P.codexChoices = function (text) {
    if (text.includes('```')) return false;
    var lines = text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var questions = [];
    for (var i = 0; i < lines.length; i++) {
      if (!/[?؟][*_]*$/.test(lines[i])) continue;
      var question = lines[i], options = [], match;
      while (i + 1 < lines.length && (match = /^(?:[-*+•]|[0-9۰-۹٠-٩]+[.)])\s+(.+)$/.exec(lines[i + 1]))) {
        options.push({ label: match[1] });
        i++;
      }
      if (options.length >= 2) questions.push({ id: 'q' + questions.length, question: question, options: options });
    }
    if (!questions.length) return false;
    this.questionCard('codex-text', { questions: questions });
    this.alertUser(this.who + ' has a question', 'question');
    return true;
  };

  // Claude asks the user (AskUserQuestion), like Claude Code itself: one question at a time,
  // a step bar on top (jump back and forth), a single choice moves on by itself, and with
  // several questions a last "Submit" step lists every answer before it is sent.
  P.questionCard = function (rid, input) {
    var self = this;
    var qs = Array.isArray(input.questions) ? input.questions : [];
    var many = qs.length > 1;
    var state = qs.map(function () { return { sel: [], other: '' }; });
    var cur = 0;
    var last = many ? qs.length : Math.max(0, qs.length - 1);   // index of the review step (many) or the only question
    var stepsEl = many ? h('div', { class: 'q-steps' }) : null;
    var review = many ? h('div', { class: 'q-block q-review hidden' }) : null;
    var blocks = [];
    var back = h('button', { class: 'btn sm q-back', onclick: function () { go(cur - 1); } }, '‹ Back');
    var next = h('button', { class: 'btn primary sm q-next', onclick: function () { if (cur >= last) submit(); else go(cur + 1); } }, 'Next ›');
    var card = h('div', { class: 'perm-card q-card', tabindex: '-1' },
      h('div', { class: 'perm-title' }, (this.who || 'Claude') + ' asks', many ? h('span', { class: 'q-count' }) : null), stepsEl);

    function value(i) {
      var vals = state[i].sel.slice();
      if (state[i].other.trim()) vals.push(state[i].other.trim());
      return vals.join(', ');
    }
    function mark(qi) {
      Array.prototype.forEach.call(state[qi].optsEl.children, function (b) { b.classList.toggle('on', state[qi].sel.indexOf(b._label) >= 0); });
    }
    function paint() {
      blocks.forEach(function (b, i) { b.classList.toggle('hidden', i !== cur); });
      if (many) {
        review.classList.toggle('hidden', cur !== qs.length);
        Array.prototype.forEach.call(stepsEl.children, function (b, i) {
          b.classList.toggle('on', i === cur);
          b.classList.toggle('ok', i < qs.length && !!value(i));
        });
        var cnt = card.querySelector('.q-count');
        if (cnt) cnt.textContent = cur < qs.length ? (cur + 1) + ' / ' + qs.length : 'review';
        if (cur === qs.length) fillReview();
      }
      back.disabled = cur === 0;
      back.classList.toggle('hidden', !many);
      next.textContent = cur >= last ? 'Answer' : 'Next ›';
    }
    function fillReview() {
      review.replaceChildren.apply(review, qs.map(function (q, i) {
        var v = value(i);
        return h('button', { class: 'q-row' + (v ? '' : ' missing'), dir: 'auto', onclick: function () { go(i); } },
          h('span', { class: 'q-row-q', dir: 'auto' }, q.header || q.question),
          h('b', { dir: 'auto' }, v || 'not answered'));
      }));
    }
    function focusStep() {
      if (self.replaying || S.active !== self) return;
      var blk = cur < blocks.length ? blocks[cur] : null;
      var el = blk ? (blk.querySelector('.q-opt.on') || blk.querySelector('.q-opt') || blk.querySelector('.q-other')) : next;
      if (el) setTimeout(function () { el.focus(); }, 30);
    }
    function go(i) {
      if (!self.perms[rid]) return;
      cur = Math.max(0, Math.min(last, i));
      paint();
      focusStep();
    }
    function submit() {
      var answers = {};
      var byId = self.codex && qs.every(function (q) { return !!q.id; });
      for (var i = 0; i < qs.length; i++) {
        var v = value(i);
        if (!v) { toast('Answer every question (or Skip)', 'warn'); go(i); return; }
        answers[byId ? qs[i].id : qs[i].question] = v;
      }
      self.answer(rid, true, false, '', byId ? { answers: answers, byQuestionId: true } : { answers: answers });
    }
    function done(qi) { if (qi >= last) submit(); else go(qi + 1); }   // one choice made: on to the next step

    if (many) qs.forEach(function (q, qi) {
      stepsEl.append(h('button', { class: 'q-step', dir: 'auto', title: q.question, onclick: function () { go(qi); } }, q.header || ('Q' + (qi + 1))));
    });
    if (many) stepsEl.append(h('button', { class: 'q-step q-step-end', onclick: function () { go(qs.length); } }, 'Submit'));

    qs.forEach(function (q, qi) {
      var opts = h('div', { class: 'q-opts' });
      (q.options || []).forEach(function (o, oi) {
        var b = h('button', { class: 'q-opt', dir: /^[^\p{L}]*[\u0600-\u06ff]/u.test(o.label) ? 'rtl' : 'auto', onclick: function () {
          var st = state[qi];
          if (q.multiSelect) {
            var k = st.sel.indexOf(o.label);
            if (k >= 0) st.sel.splice(k, 1); else st.sel.push(o.label);
            mark(qi);
            paint();
            return;
          }
          st.sel = [o.label]; st.other = ''; other.value = '';
          mark(qi);
          done(qi);
        } }, h('b', { dir: 'auto' }, oi < 9 ? h('span', { class: 'q-num' }, (oi + 1) + '') : null, o.label), o.description ? h('span', { class: 'qd', dir: 'auto' }, o.description) : null);
        b._label = o.label;
        opts.append(b);
      });
      var other = h('input', { class: 'inp q-other', dir: 'auto', placeholder: 'Other answer…' });
      other.addEventListener('input', function () {
        state[qi].other = other.value;
        if (other.value && !q.multiSelect) { state[qi].sel = []; mark(qi); }
      });
      other.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); ev.stopPropagation(); if (value(qi)) done(qi); else submit(); }
      });
      state[qi].optsEl = opts;
      var blk = h('div', { class: 'q-block', dir: 'auto' },
        q.header ? h('span', { class: 'q-head' }, q.header) : null,
        h('div', { class: 'q-text', dir: 'auto' }, q.question),
        q.multiSelect ? h('div', { class: 'q-hint' }, 'choose one or more') : null,
        opts, other);
      blocks.push(blk);
      card.append(blk);
    });
    if (review) card.append(review);
    var TRc = window.SWTranslate;   // the Persian under the question and its options; the answer stays the original
    var trBtn = TRc && TRc.ready() ? h('button', { class: 'btn sm q-tr', onclick: function () {
      trBtn.disabled = true;
      TRc.translateCard(card).then(function () { trBtn.remove(); }, function () { trBtn.disabled = false; });
    } }, 'Translate') : null;
    card.append(h('div', { class: 'perm-actions' }, back, next,
      h('button', { class: 'btn sm', onclick: function () { self.answer(rid, false, false, 'The user declined to answer these questions.'); } }, 'Skip'), trBtn));

    // keys like Claude Code: ←/→ (or Tab) between steps, 1–9 picks an option
    card.addEventListener('keydown', function (ev) {
      if (!self.perms[rid] || ev.isComposing || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      var inInput = ev.target && ev.target.tagName === 'INPUT';
      if (inInput) return;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        if (!many) return;
        ev.preventDefault();
        go(cur + (ev.key === 'ArrowRight' ? 1 : -1));
        return;
      }
      if (/^[1-9]$/.test(ev.key) && cur < blocks.length) {
        var b = state[cur].optsEl.children[+ev.key - 1];
        if (b) { ev.preventDefault(); b.click(); }
      }
    });

    this.perms[rid] = card;
    paint();
    if (window.SWTranslate) window.SWTranslate.localize(card);   // shown in Persian, answered with the original
    this.add(card);
    SW.dockApproval(this, card);
    focusStep();
  };

  // plan mode finished: approve (and how to continue) or keep planning with feedback
  P.planCard = function (rid, input) {
    var self = this;
    var fb = h('textarea', { class: 'inp hidden', dir: 'auto', rows: 3, placeholder: 'What should change in the plan?' });
    var card = h('div', { class: 'perm-card plan-card' },
      h('div', { class: 'perm-title' }, 'Claude’s plan'),
      h('div', { class: 'plan-body' }, markdown(input.plan || '', this)),
      h('div', { class: 'perm-actions' },
        h('button', { class: 'btn primary sm', title: 'Start, editing files without asking', onclick: function () {
          self.answer(rid, true, false, '', null, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
        } }, 'Approve · auto-edit'),
        h('button', { class: 'btn sm', title: 'Start, but ask before each edit', onclick: function () {
          self.answer(rid, true, false, '', null, [{ type: 'setMode', mode: 'default', destination: 'session' }]);
        } }, 'Approve · ask'),
        h('button', { class: 'btn sm', onclick: function () {
          if (fb.classList.contains('hidden')) { fb.classList.remove('hidden'); fb.focus(); return; }
          self.answer(rid, false, false, fb.value.trim() || 'Keep planning; the user did not approve this plan yet.');
        } }, 'Keep planning…')),
      fb);
    fb.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); self.answer(rid, false, false, fb.value.trim() || 'Keep planning.'); }
    });
    this.perms[rid] = card;
    this.add(card);
    SW.dockApproval(this, card);
  };

  P.closePerm = function (rid, text) {
    var card = this.perms[rid];
    if (!card) return;
    SW.undockApproval(card);
    card.classList.add('done');
    var a = card.querySelector('.perm-actions');
    if (a) a.replaceChildren(h('span', { class: 'perm-done', dir: 'auto' }, text));
    Array.prototype.forEach.call(card.querySelectorAll('.deny-msg, .q-other, textarea'), function (x) { x.remove(); });
    Array.prototype.forEach.call(card.querySelectorAll('.q-opt, .q-step, .q-row'), function (x) { x.disabled = true; });
    if (card.classList.contains('q-card')) {         // in the history: every question at once, no step bar
      Array.prototype.forEach.call(card.querySelectorAll('.q-steps, .q-review, .q-count'), function (x) { x.remove(); });
      Array.prototype.forEach.call(card.querySelectorAll('.q-block'), function (x) { x.classList.remove('hidden'); });
    }
    delete this.perms[rid];
    if (this.pendingPerm === rid) this.pendingPerm = null;
    if (!Object.keys(this.perms).length) this.el.classList.remove('bell');          // answered (here or elsewhere)
  };

  // ------------------------------------------------------------ composer
  P.autosize = function () {
    this.ta.style.height = 'auto';
    this.ta.style.height = Math.min(260, this.ta.scrollHeight + 2) + 'px';
  };

  P.key = function (e) {
    if (e.isComposing) return;
    if (SW.isGlobalShortcut(e)) return;
    var popup = !this.slashEl.classList.contains('hidden') && (this.slashItems || []).some(function (x) { return x.kind === 'cmd' || x.kind === 'file' || x.kind === 'path'; });
    if (popup && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      var n = this.slashItems.length;
      this.slashSel = (this.slashSel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      this.markSlash();
      return;
    }
    if (popup && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
      e.preventDefault();
      this.pickSlash(this.slashSel);
      return;
    }
    if (this.pendingPerm && !this.ta.value && /^[123]$/.test(e.key)) {
      e.preventDefault();
      var card = this.perms[this.pendingPerm];
      if (e.key === '1') this.answer(this.pendingPerm, true, false);
      else if (e.key === '2' && card && card.querySelectorAll('.perm-actions .btn').length > 2) this.answer(this.pendingPerm, true, true);
      else if (e.key === '3') this.answer(this.pendingPerm, false, false);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !(this.touch && !e.metaKey)) { e.preventDefault(); this.submit(); return; }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (popup) { this.slashEl.classList.add('hidden'); return; }
      if (this.busy) this.interrupt();
      return;
    }
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      var i = MODES.findIndex(function (m) { return m[0] === this.mode; }, this);
      var next = MODES[(i + 1) % MODES.length][0];
      this.send({ t: 'mode', mode: next });
      return;
    }
    var ta = this.ta;
    if (e.key === 'ArrowUp' && this.history.length && (!ta.value || (ta.selectionStart === 0 && ta.selectionEnd === 0))) {
      e.preventDefault();
      this.histPos = this.histPos < 0 ? this.history.length - 1 : Math.max(0, this.histPos - 1);
      ta.value = this.history[this.histPos];
      this.autosize();
    } else if (e.key === 'ArrowDown' && this.histPos >= 0 && ta.selectionStart === ta.value.length) {
      e.preventDefault();
      this.histPos++;
      if (this.histPos >= this.history.length) { this.histPos = -1; ta.value = ''; } else ta.value = this.history[this.histPos];
      this.autosize();
    }
  };

  // popup under the input: "/" commands at the start, "@" project files anywhere
  var codexActions = [
    ['model', 'Choose model and reasoning effort'], ['plan', 'Switch to read-only planning'],
    ['review', 'Review uncommitted changes'], ['compact', 'Compact this conversation'],
    ['handoff', 'Continue with a summary in a new chat'], ['agents', 'Show subagents'],
    ['mcp', 'List MCP servers and tools'], ['goal', 'Show or set a goal · clear to remove'],
    ['usage', 'Show Codex usage'], ['reasoning', 'Choose reasoning effort'], ['pin', 'Pin or unpin the tab'],
    ['rename', 'Rename this conversation'], ['archive', 'Archive this conversation'],
    ['project', 'Start a chat in a project'], ['chat', 'Start a chat without a project'],
    ['side', 'Open a separate chat here'], ['local', 'Start on this computer'],
    ['persistent', 'Set a goal for this thread'], ['mention', 'Select a file'], ['feedback', 'Open the Codex issue tracker'],
    ['fork', 'Branch this conversation into a new tab'], ['diff', 'Show project changes'], ['status', 'Show session details'],
    ['permissions', 'Choose permission mode'], ['new', 'Start a new chat'],
    ['resume', 'Browse previous sessions'], ['init', 'Create or improve AGENTS.md'],
    ['skills', 'Browse available skills']
  ].map(function (pair) { return { name: pair[0], description: pair[1], local: true }; });

  P.slashPopup = function () {
    var self = this;
    var v = this.ta.value, pos = this.ta.selectionStart;
    var items = null, pt;
    var sm = v.match(/^\/([\w.:-]*)$/);
    var skillsOnly = this.codex && v.match(/^\/skills ([\w.:-]*)$/);
    if (skillsOnly) sm = skillsOnly;
    var commands = skillsOnly ? this.commands.filter(function (c) { return c.skill; })
      : this.codex ? codexActions.concat(this.commands) : this.commands;
    if (this.codex && SW.S && SW.S.web) commands = commands.filter(function (c) { return !c.local || c.name !== 'local'; });
    var saved = sm && !skillsOnly && window.SWPrompts ? SWPrompts.match(sm[1], this.info.spec.project || '') : [];
    if (sm && (commands.length || saved.length || window.SWPrompts)) {
      var q = sm[1].toLowerCase();
      items = saved.map(function (p) { return { kind: 'prompt', p: p }; }).concat(commands.filter(function (c) { return c.name.toLowerCase().indexOf(q) === 0; }).slice(0, this.codex ? commands.length : 12)
        .map(function (c) { return { kind: 'cmd', c: c }; }));
      if (!skillsOnly && window.SWPrompts && !q) items.push({ kind: 'manage' });
    } else if ((pt = this.pathToken(v, pos))) {
      // a path on the server: ~/… or /… — the SSH user's files, like @ for the project
      this.mentionStart = pos - pt.length;
      var dir = pt.slice(0, pt.lastIndexOf('/') + 1), pre = pt.slice(dir.length);
      var list = this.serverDir(dir);
      if (!list) items = [{ kind: 'loading', text: 'loading ' + dir + '…' }];
      else if (list.error) items = [{ kind: 'none', text: list.error }];
      else {
        var pl = pre.toLowerCase();
        var ents = list.entries.filter(function (e) { return (pre[0] === '.' || e.name[0] !== '.') && e.name.toLowerCase().indexOf(pl) >= 0; });
        ents.sort(function (a, b) { return (b.name.toLowerCase().indexOf(pl) === 0) - (a.name.toLowerCase().indexOf(pl) === 0) || (b.dir - a.dir); });
        items = ents.slice(0, 60).map(function (e) { return { kind: 'path', path: dir + e.name + (e.dir ? '/' : ''), name: e.name + (e.dir ? '/' : '') }; });
        if (!items.length) items = [{ kind: 'none' }];
      }
    } else {
      var mm = v.slice(0, pos).match(/(^|\s)@([^\s@]*)$/);
      if (mm && this.info.spec.project) {
        this.mentionStart = pos - mm[2].length - 1;
        if (!this.files) { this.loadFiles(); items = [{ kind: 'loading' }]; }
        else items = this.matchFiles(mm[2]).map(function (f) { return { kind: 'file', path: f }; });
        if (items && !items.length) items = [{ kind: 'none' }];
      }
    }
    if (!items || !items.length) { this.slashEl.classList.add('hidden'); this.slashItems = []; return; }
    this.slashItems = items;
    this.slashSel = 0;
    this.slashEl.replaceChildren.apply(this.slashEl, items.map(function (it, i) {
      if (it.kind === 'loading') return h('div', { class: 'sl muted' }, it.text || 'loading files…');
      if (it.kind === 'none') return h('div', { class: 'sl muted' }, it.text || 'no match');
      if (it.kind === 'path') {
        return h('div', { class: 'sl', title: it.path, onmousedown: function (e) { e.preventDefault(); self.pickSlash(i); } },
          h('span', { class: 'fi' }, /\/$/.test(it.path) ? '📁' : '📄'), h('span', { class: 'fp', dir: 'ltr' }, it.name));
      }
      if (it.kind === 'prompt' || it.kind === 'manage') {
        return h('div', { class: 'sl' + (it.kind === 'manage' ? ' muted' : ''), onmousedown: function (e) { e.preventDefault(); self.pickSlash(i); } },
          it.kind === 'manage' ? h('span', null, '★ saved prompts…')
            : [h('span', { class: 'fi' }, '★'), h('b', { dir: 'auto' }, '/' + it.p.name), h('span', { class: 'sd', dir: 'auto' }, it.p.text.slice(0, 80))]);
      }
      var row = it.kind === 'cmd'
        ? [h('b', { dir: 'ltr' }, '/' + it.c.name), it.c.argumentHint ? h('span', { class: 'muted', dir: 'ltr' }, ' ' + it.c.argumentHint) : null,
          it.c.description ? h('span', { class: 'sd', dir: 'auto' }, it.c.description) : null]
        : [h('span', { class: 'fi' }, /\/$/.test(it.path) ? '📁' : '📄'), h('span', { class: 'fp', dir: 'ltr' }, it.path)];
      return h('div', { class: 'sl', onmousedown: function (e) { e.preventDefault(); self.pickSlash(i); } }, row);
    }));
    this.slashEl.classList.remove('hidden');
    this.markSlash();
  };

  // the word before the caret, when it is a path on the server: ~/… or /… (a "/" at the very
  // start of the message without a second "/" stays a slash command)
  P.pathToken = function (v, pos) {
    var m = v.slice(0, pos).match(/(^|\s)((?:~\/|\/)[^\s]*)$/);
    if (!m) return null;
    var tok = m[2], atStart = m.index === 0 && !m[1];
    if (tok[0] === '/' && atStart && tok.indexOf('/', 1) < 0) return null;
    return tok;
  };

  // folder listings on the server, kept for 30 s (no SSH call for every key)
  var DIRS = {};
  P.serverDir = function (dir) {
    var self = this, key = (this.info.spec.project || '') + '|' + dir, c = DIRS[key];
    if (c && (c.loading || Date.now() - c.t < 30000)) return c.data;
    DIRS[key] = { loading: true, data: null, t: Date.now() };
    api('GET', 'server-ls?path=' + encodeURIComponent(dir) + '&project=' + encodeURIComponent(this.info.spec.project || '')).then(function (d) {
      DIRS[key] = { data: { entries: d.entries || [] }, t: Date.now() };
    }).catch(function (e) {
      DIRS[key] = { data: { error: e.message }, t: Date.now() };
    }).then(function () { if (document.activeElement === self.ta) self.slashPopup(); });
    return null;
  };

  P.loadFiles = function () {
    var self = this;
    if (this.loadingFiles) return;
    this.loadingFiles = true;
    api('GET', 'files/' + encodeURIComponent(this.info.spec.project)).then(function (d) {
      self.files = d.files || [];
      self.loadingFiles = false;
      if (document.activeElement === self.ta) self.slashPopup();
      setTimeout(function () { self.files = null; }, 120000);          // re-read later (new files)
    }).catch(function (e) { self.loadingFiles = false; self.files = []; fail(e); });
  };

  P.matchFiles = function (q) {
    q = q.toLowerCase();
    var files = this.files || [];
    if (!q) return files.filter(function (f) { return f.split('/').length <= (/\/$/.test(f) ? 2 : 1); }).slice(0, 40);
    var scored = [];
    for (var i = 0; i < files.length && scored.length < 4000; i++) {
      var f = files[i], fl = f.toLowerCase();
      var at = fl.indexOf(q);
      if (at < 0) continue;
      var base = fl.replace(/\/$/, '').split('/').pop();
      var score = base.indexOf(q) === 0 ? 0 : base.indexOf(q) > 0 ? 1 : fl.indexOf(q) === 0 ? 2 : 3;
      scored.push([score, f.length, f]);
    }
    scored.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    return scored.slice(0, 40).map(function (x) { return x[2]; });
  };

  P.markSlash = function () {
    var sel = this.slashSel;
    Array.prototype.forEach.call(this.slashEl.children, function (c, i) { c.classList.toggle('sel', i === sel); });
    var cur = this.slashEl.children[sel];
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  };

  P.pickSlash = function (i) {
    var self = this, it = this.slashItems[i];
    if (!it) return;
    if (it.kind === 'prompt') {                 // a saved prompt: its text into the message box
      this.ta.value = it.p.text;
      this.slashEl.classList.add('hidden');
    } else if (it.kind === 'manage') {
      this.ta.value = '';
      this.slashEl.classList.add('hidden');
      SWPrompts.dialog(this.info.spec.project || '');
      return;
    } else if (it.kind === 'cmd') {
      this.slashEl.classList.add('hidden');
      if (this.codex && it.c.local) {
        this.ta.value = '';
        this.autosize();
        switch (it.c.name) {
          case 'new': return this.newChat();
          case 'model': case 'permissions': case 'reasoning': return this.optsMenu();
          case 'usage': return SW.usageDialog('codex');
          case 'rename': return SW.renameTab(this);
          case 'pin': return SW.togglePin(this);
          case 'archive':
            if (this.busy || !this.sessionId) return toast('Select an idle saved chat first', 'warn');
            return SW.confirmDlg('Archive this Codex chat?', 'Archive').then(function (ok) {
              if (ok) self.sendText('/archive');
            });
          case 'project':
            return SW.showMenu(80, 80, SW.S.projects.filter(function (p) {
              return self.agent === 'codex' ? p.localExists : p.remote;
            }).map(function (p) { return { label: p.name, action: function () {
              SW.openSession({ kind: 'chat', project: p.name, agent: self.agent });
            } }; }));
          case 'local': case 'side': case 'chat':
            return SW.openSession({ kind: 'chat', project: it.c.name === 'chat' ? undefined : this.info.spec.project,
              agent: it.c.name === 'local' ? 'codex' : this.agent, dev: it.c.name === 'local' ? undefined : this.info.spec.dev });
          case 'resume': return SW.historyDialog(this.info.spec.project, this.agent);
          case 'plan': this.modeSel.value = this.modeSel.value === 'plan' ? 'default' : 'plan'; this.send({ t: 'mode', mode: this.modeSel.value }); this.paintOpts(); break;
          case 'status': this.system([this.agent, this.modelSel.value, this.effortSel.value, this.modeSel.value,
            this.busy ? 'working' : 'idle', this.info.spec.project, this.ctxEl.title, this.limitBtn && this.limitBtn.title, this.sessionId].filter(Boolean).join(' · '), 'mark'); break;
          case 'compact': return this.compact();
          case 'review': case 'fork': case 'mcp': return this.sendText('/' + it.c.name);
          case 'feedback': return window.open('https://github.com/openai/codex/issues/new/choose', '_blank', 'noopener');
          case 'persistent': case 'goal': this.ta.value = '/goal '; break;
          case 'mention': this.ta.value = '@'; this.ta.focus(); return this.slashPopup();
          case 'agents': return this.treeMenu(this.treeEl);
          case 'handoff': return this.handoff();
          case 'diff': return SW.openSession({ kind: 'changes', project: this.info.spec.project });
          case 'init': return this.sendText('Inspect the repository and its existing instructions. Create or improve AGENTS.md with accurate setup, build, test and contribution guidance. Preserve existing rules and do not change other files.');
          case 'skills':
            if (!this.commands.some(function (c) { return c.skill; })) { this.system('No skills reported by Codex.', 'mark'); break; }
            this.ta.value = '/skills '; this.ta.focus();
            this.slashPopup();
            return;
        }
      } else this.ta.value = (it.c.skill ? '$' : '/') + it.c.name + ' ';
    } else if (it.kind === 'file' || it.kind === 'path') {
      var v = this.ta.value, pos = this.ta.selectionStart;
      var isDir = /\/$/.test(it.path);
      var ins = (it.kind === 'file' ? '@' : '') + it.path + (isDir ? '' : ' ');
      this.ta.value = v.slice(0, this.mentionStart) + ins + v.slice(pos);
      var caret = this.mentionStart + ins.length;
      this.ta.setSelectionRange(caret, caret);
      if (isDir) { this.slashPopup(); this.ta.focus(); return; }   // keep browsing inside the folder
      this.slashEl.classList.add('hidden');
    } else return;
    this.autosize();
    this.ta.focus();
  };

  var FILE_REF = 'application/x-simab-file';
  function canDrop(e) {
    var dt = e.dataTransfer;
    return dt && (Array.from(dt.types || []).some(function (t) { return t === FILE_REF || t === 'Files'; }) ||
      Array.from(dt.items || []).some(function (i) { return i.kind === 'file'; }) || (dt.files || []).length);
  }

  P.dropFiles = function (e) {
    this.body.classList.remove('drop-active');
    if (!canDrop(e)) return;
    e.preventDefault(); e.stopPropagation();
    var dt = e.dataTransfer, raw = dt.getData && dt.getData(FILE_REF);
    if (raw) {
      var ref;
      try { ref = JSON.parse(raw); } catch (_) { return; }
      if (!ref || typeof ref.path !== 'string' || ref.project !== (this.info.spec.project || '')) {
        toast('Drop files from the same project', 'warn'); return;
      }
      var path = ref.path;
      var at = typeof this.ta.selectionStart === 'number' ? this.ta.selectionStart : this.ta.value.length;
      var tag = '@' + (/\s/.test(path) ? JSON.stringify(path) : path) + ' ';
      this.ta.value = this.ta.value.slice(0, at) + (at && !/\s/.test(this.ta.value[at - 1]) ? ' ' : '') + tag + this.ta.value.slice(this.ta.selectionEnd || at);
      this.ta.focus(); this.autosize(); this._updateActionBtn();
      return;
    }
    this.addFiles(dt.files || []);
  };

  P.pasteFiles = function (e) {
    var items = (e.clipboardData && e.clipboardData.files) || [];
    var imgs = Array.prototype.filter.call(items, function (f) { return /^image\//.test(f.type); });
    if (!imgs.length) return;
    e.preventDefault();
    this.addFiles(imgs);
  };

  P.addFiles = function (files) {
    var self = this;
    Array.prototype.forEach.call(files, function (f) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) {
        if (f.size > 256 * 1024) { toast('Text attachment limit is 256 KB per file', 'warn'); return; }
        if (!/^text\//.test(f.type) && !/\.(md|txt|json|jsonl|csv|tsv|log|html?|css|scss|[cm]?[jt]sx?|py|go|rs|rb|sh|php|java|c|cpp|h|cs|xml|ya?ml|toml|sql|vue|svelte|ini|conf|diff|patch)$/i.test(f.name || '')) {
          toast('Choose an image or text file, or drag a project path from Files', 'warn'); return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          var text = String(reader.result);
          if (/\x00/.test(text)) { toast('Binary files cannot be sent as text', 'warn'); return; }
          self.attachments.push({ name: f.name, text: text }); self.renderAttach();
        };
        reader.onerror = function () { toast('Cannot read ' + f.name, 'err'); };
        reader.readAsText(f);
        return;
      }
      if (f.size > 5 * 1024 * 1024) { toast('Image is larger than 5 MB', 'warn'); return; }
      var r = new FileReader();
      r.onload = function () {
        var data = String(r.result).split(',')[1];
        self.attachments.push({ type: f.type, data: data, url: r.result });
        self.renderAttach();
      };
      r.readAsDataURL(f);
    });
  };

  P.renderAttach = function () {
    var self = this;
    this.attachEl.classList.toggle('hidden', !this.attachments.length);
    this.attachEl.replaceChildren.apply(this.attachEl, this.attachments.map(function (a, i) {
      return h('div', { class: a.name ? 'thumb text-file' : 'thumb' }, a.name ? h('span', { title: a.name, dir: 'auto' }, a.name) : h('img', { src: a.url, alt: '', title: 'Click to view', onclick: function () { SW.viewImage(a.url); } }),
        h('button', { title: 'Remove', onclick: function () { self.attachments.splice(i, 1); self.renderAttach(); } }, '×'));
    }));
  };

  // Watching a conversation another Claude runs (VS Code, a terminal): read-only, with a way in.
  var WHERE = { simab: 'this app', vscode: 'VS Code', terminal: 'a terminal', other: 'another program' };
  P.setWatch = function (w) {
    var self = this, project = this.info.spec.project, conv = this.info.spec.resume || this.sessionId;
    this.watching = w;
    this.pane.classList.add('watching');
    this.setBusy(w.status === 'busy');
    var where = WHERE[w.owner] || 'another program';
    var cont = h('button', { class: 'btn sm primary', onclick: function () {
      var x = SW.runningConv(project, conv);
      var go = function () {
        SW.closeTab(self, true);
        SW.openSession({ kind: 'chat', project: project, resume: conv, title: self.info.title.replace(/^Watch · /, 'Claude · '), force: true });
      };
      if (!x) { go(); return; }
      SW.confirmDlg('Stop it in ' + where + ' and continue here?', 'Continue here').then(function (ok) {
        if (ok) SW.claudeStop(project, x).then(go).catch(fail);
      });
    } }, 'Continue here');
    var stop = w.running ? h('button', { class: 'btn sm danger', onclick: function () {
      var x = SW.runningConv(project, conv);
      if (!x) return;
      SW.confirmDlg('Stop the Claude running this conversation in ' + where + '?', 'Stop', true).then(function (ok) {
        if (ok) SW.claudeStop(project, x).then(function () { toast('Stopped', 'ok'); }).catch(fail);
      });
    } }, 'Stop it') : null;
    this.watchBar.classList.remove('hidden');
    this.watchBar.replaceChildren.apply(this.watchBar, [
      h('span', null, 'Watching — ', w.running ? 'runs in ' + where + (w.status === 'busy' ? ', working' : w.status ? ', ' + w.status : '') : 'not running any more'),
      h('span', { class: 'grow' }), stop, cont].filter(Boolean));
  };

  P.submit = function (fa) {
    if (this.stateSeen === false || this.historyFailed) return;
    if (this.codex && this.setupState !== 'ready') { this.scrollEnd(); return; }
    if (this.watching || this.trBusy) return;    // translating: the Persian original must not slip out
    var text = this.ta.value.trim();
    if (!text && !this.attachments.length) return;
    if (this.gone) { toast('This conversation has ended — start a new one', 'warn'); return; }
    if (this.conn !== 'online') { toast('No connection yet — your message stays here; send it when it is back', 'warn'); return; }
    // English chat: a Persian prompt is translated first, then the English goes out with the Persian under it
    var TR = window.SWTranslate;
    if (typeof fa !== 'string') fa = '';
    if (!fa && text && !(this.codex && text.startsWith('/goal ')) && this.english && TR && TR.ready() && TR.hasFa(text)) {
      var me = this;
      this.trBusy = true; this.enBtn.classList.add('busy'); this.ta.readOnly = true;
      this.setPhase('work', 'translating…');
      TR.toEn(text).then(function (en) {
        me.trBusy = false; me.ta.readOnly = false;
        en = (en || '').trim();
        if (!en) throw new Error('empty answer');
        me.ta.value = en;
        me.submit(text);
      }).catch(function (e) {
        me.ta.value = text;
        toast('Translate failed: ' + e.message + ' — your text stays here', 'warn');
        if (!me.busy) me.setPhase('idle', 'ready');
      }).then(function () { me.trBusy = false; me.ta.readOnly = false; me.enBtn.classList.remove('busy'); });
      return;
    }
    if (fa && TR && TR.remember) TR.remember(text, fa);
    var queued = this.busy;              // Claude is working: the message waits for its turn
    if (!queued) {
      this.turnStart = Date.now();
      this.tokBase = 0; this.msgTok = 0; this.outTokens = 0;
    }
    var content = this.attachments.map(function (a) {
      if (a.name) return { type: 'text', text: 'Attached file ' + JSON.stringify(a.name) + '\n' + a.text };
      return { type: 'image', source: { type: 'base64', media_type: a.type, data: a.data } }; });
    if (text) content.push({ type: 'text', text: text });
    if (fa) content.push({ type: 'text', text: EN_REPLY });   // hidden in the chat (stripReminders)
    if (!this.send({ t: 'send', content: content })) return;
    if (!queued) this.closePerm('codex-text', 'Closed');
    // show it right away; Claude echoes it back a few seconds later
    var el = h('div', { class: 'umsg pending' + (queued ? ' queued' : '') }, text ? h('div', { class: 'ubody', dir: 'auto' }, text) : null,
      fa ? h('div', { class: 'ufa', dir: 'auto', title: 'What you wrote' }, fa) : null,
      this.attachments.filter(function (a) { return a.name; }).map(function (a) { return h('div', { class: 'file-sent', dir: 'auto' }, a.name); }),
      thumbs(this.attachments.filter(function (a) { return a.url; }).map(function (a) { return a.url; })),
      queued ? h('div', { class: 'qlabel', title: this.who + ' reads it as soon as it can — usually right after the current step' }, 'queued') : null);
    if (queued && this.codex) this.queueEl.append(el);
    else this.add(el);
    (this.echoes = this.echoes || []).push({ text: content.filter(function (b) { return b.type === 'text' && b.text !== EN_REPLY; })
      .map(function (b) { return b.text; }).join('\n\n').trim(), el: el });
    if (text) { this.history.push(text); this.histPos = -1; }
    this.ta.value = '';
    if (this.voice) this.voice.abort();      // sent (with the live text): dictation is done
    this.attachments = [];
    this.renderAttach();
    this.autosize();
    this.slashEl.classList.add('hidden');
    this.stick = true;
    this.setBusy(true);
    if (!queued) this.setPhase('work', 'sending…');
    else this.renderStatus();
  };

  P.interrupt = function () { this.send({ t: 'interrupt' }); };

  // ------------------------------------------------------------ tab actions
  P.connectPC = function () {
    var tab = this;
    if (tab.busy || (tab.echoes || []).length) return toast('Wait for queued messages to finish.', 'warn');
    var projects = (S.projects || []).filter(function (p) {
      if (!p.localExists || !p.remote || p.elsewhere) return false;
      if (p.name === tab.info.spec.project && p.source === 'mutagen' && !p.localOnly) return true;
      return p.localOnly && p.remote.includes('/.simab-mnt/');
    }).sort(function (a, b) { return Number(b.name === tab.info.spec.project) - Number(a.name === tab.info.spec.project); });
    var body = h('div', {}, h('p', null, projects.length
      ? 'Choose a connected project. Codex will restart in that folder with the same conversation and computer permissions.'
      : 'Connect this computer in Settings → Computers. Check the current synced folder or add a mounted Local only project.'));
    var md = SW.openModal({ title: 'Connect this chat to this computer', body: [body] });
    projects.forEach(function (p) {
      body.append(h('button', { class: 'btn', onclick: function () {
        md.close();
        SW.confirmDlg('Continue this conversation in ' + p.local + '? ' + (p.source === 'mutagen'
          ? 'Commands will run on this computer. Sync stays on.' : 'Codex will use this project’s rules and computer tools.'), 'Connect').then(function (ok) {
          if (!ok || tab.busy || (tab.echoes || []).length) return;
          api('POST', 'sessions/' + tab.id + '/connect-pc', { project: p.name }).then(function (info) {
            tab.info = info;
            tab.alive = true;
            toast('Restarting Codex in ' + p.name, 'ok');
          }).catch(fail);
        });
      } }, p.name + (p.source === 'mutagen' ? ' · Sync' : '') + ' · ' + p.local));
    });
  };

  P.restart = function () {
    var self = this;
    api('POST', 'sessions/' + this.id + '/restart').then(function (info) { self.info = info; self.alive = true; }).catch(function (err) {
      if (self.codex && self.setupState !== 'ready') self.codexState('connection', err.message);
      else fail(err);
    });
  };
  P.stop = function () { this.interrupt(); };

  P.savedMessages = function () {
    var tab = this, project = this.info.spec.project, items = [];
    var body = h('div', { class: 'saved-messages' }, 'Loading…');
    var md = SW.openModal({ title: 'Saved messages — ' + project, body: body });
    function button(label, click, style) {
      return h('button', { class: 'btn sm ' + (style || ''), onclick: click }, label);
    }
    async function update(data, trigger) {
      if (trigger) trigger.disabled = true;
      try {
        var result = await api('POST', 'saved-messages/' + encodeURIComponent(project), data);
        items = result.items;
        list();
      } catch (err) {
        if (trigger) trigger.disabled = false;
        else body.replaceChildren(button('Retry', function () { update(data); }));
        fail(err);
      }
    }
    function insert(text) {
      var ta = tab.ta;
      ta.value += (ta.value && !ta.value.endsWith('\n') ? '\n' : '') + text;
      md.close();
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function edit(item) {
      var title = h('input', { class: 'inp saved-title', dir: 'auto', maxlength: 120,
        placeholder: 'Title (optional)', 'aria-label': 'Message title' });
      title.value = (item && item.title) || '';
      var ta = h('textarea', { class: 'inp starter-ta', rows: 9, dir: 'auto', maxlength: 20000, placeholder: 'Message text' });
      ta.value = item ? item.text : tab.ta.value;
      var save = button('Save', function () {
        if (!ta.value.trim()) { ta.focus(); return; }
        update({ action: item ? 'edit' : 'add', id: item && item.id, title: title.value.trim(), text: ta.value }, save);
      }, 'primary');
      body.replaceChildren(title, ta, h('div', { class: 'saved-row' }, button('Cancel', list), save));
      title.focus();
    }
    function list() {
      body.replaceChildren(button('New message', function () { edit(); }, 'primary'));
      if (!items.length) body.append(h('div', { class: 'muted' }, 'Save a message to reuse it in this project.'));
      items.forEach(function (item) {
        var remove = button('Delete', async function () {
          if (await SW.confirmDlg('Delete this saved message?', 'Delete', true))
            update({ action: 'delete', id: item.id }, remove);
        });
        body.append(h('div', { class: 'saved-row' },
          h('button', { class: 'saved-text', dir: 'auto', title: 'Insert into chat',
            onclick: function () { insert(item.text); } },
            item.title ? h('strong', { dir: 'auto' }, item.title) : null,
            h('span', { dir: 'auto' }, item.text)),
          button('Edit', function () { edit(item); }), remove));
      });
    }
    return update({ action: 'list' });
  };

  P.tryStarter = function () {
    if (!this.pendingStarter || this.starterWaitingForLink) return;
    if (!this.busy && this.codex && this.setupState !== 'ready') return;
    this.pendingStarter = false;
    if (!this.busy) this.prefillStarter();
  };

  // a new, empty conversation of a project with a starter message: the box starts with it
  P.prefillStarter = function () {
    var p = SW.project(this.info.spec.project);
    if (!p || !p.starter || this.info.spec.watch || this.watching || this.ta.value.trim()) return;
    if (this.sessionId || this.info.spec.resume || this.msgs.querySelector('.umsg') || this.msgs.querySelector('.amsg')) return;
    this.ta.value = p.starter.replace(/\s+$/, '') + '\n\n';
    this.ta.setSelectionRange(this.ta.value.length, this.ta.value.length);
    this.autosize();
  };

  // ------------------------------------------------------------ keeping a chat cheap
  // every message sends the whole conversation again: a long one costs more on each turn
  var CTX_LONG = 120000;
  var HANDOFF_ASK = 'Write a short handoff note so this work can continue in a NEW conversation: the goal, ' +
    'what is done (files with line numbers), decisions and why, what is left, and the next step. ' +
    'No code blocks, under 300 words. Do not change any files.';
  var LEAN_MARK = '<!-- simab: token-saving rules -->';
  var LEAN_RULES = LEAN_MARK + '\n## Token-saving rules\n' +
    '- Find, then read: search (grep) first, then read only the lines you need. Never read a whole big, generated or lock file. Never read a file twice.\n' +
    '- Keep tool output short: pipe to head/tail; builds and tests `2>&1 | tail -30`.\n' +
    '- Small edits: the smallest unique text to replace; write whole files only when new.\n' +
    '- No sub-agents for a search of a few steps.\n' +
    '- Run only the tests for what changed.\n' +
    '- Act once you know enough; keep answers short: what changed, file:line, what is left.\n';

  // the context Claude read for one answer: everything sent in, cached or not
  function ctxTokens(u) {
    if (!u) return 0;
    return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
  }
  SW.ctxTokens = ctxTokens;
  SW.LEAN_RULES = LEAN_RULES;

  P.setCtx = function (n, limit) {
    this.ctxTok = n;
    this.ctxLimit = n && Number(limit) > 0 ? Number(limit) : 0;
    if (!this.ctxEl) return;
    this.ctxEl.classList.toggle('hidden', !n);
    this.ctxEl.classList.toggle('long', n >= CTX_LONG);
    var percent = this.ctxLimit ? Math.min(100, Math.round(n * 100 / this.ctxLimit)) : null;
    this.ctxEl.classList.toggle('measured', percent !== null);
    this.ctxEl.style.setProperty('--fill', (percent || 0) + '%');
    this.ctxEl.textContent = percent !== null ? percent + '%' : n ? fmtTok(n) : '';
    if (percent !== null) {
      this.ctxEl.title = fmtTok(n) + ' / ' + fmtTok(this.ctxLimit) + ' context tokens';
      this.ctxEl.classList.toggle('long', percent >= 80);
      return;
    }
    this.ctxEl.title = n ? 'This conversation: ' + fmtTok(n) + ' tokens are sent with every message' +
      (n >= CTX_LONG ? ' — long: continue in a new chat to spend less' : '') : '';
  };

  P.ctxMenu = function (anchor) {
    if (this.agent && !this.codex) { toast(this.ctxEl.title, 'ok'); return; }
    var self = this, r = anchor.getBoundingClientRect();
    SW.showMenu(r.left, r.top, [
      { label: 'Continue in a new chat (with a summary)', action: function () { self.handoff(); } },
      { label: 'Compact this conversation', action: function () { self.compact(); } },
      { label: 'Add token-saving rules to CLAUDE.md', action: function () { self.leanRules(); } }
    ].slice(0, this.codex ? 2 : 3));
  };

  // a long conversation: offer once to go on in a fresh one
  P.suggestFresh = function (line) {
    var self = this;
    if (this.freshShown || (this.agent && !this.codex) || (this.ctxTok || 0) < Math.min(CTX_LONG, (this.ctxLimit || Infinity) * 0.8)) return;
    this.freshShown = true;
    line.append(h('div', { class: 'rl-hint rl-fresh' }, 'Long conversation (' + fmtTok(this.ctxTok) + ' tokens each message). ',
      h('button', { class: 'rl-retry', title: 'Start a new chat with a summary', onclick: function () { self.handoff(); } }, 'Continue in a new chat'),
      h('button', { class: 'rl-retry', title: 'Shorten this conversation (/compact)', onclick: function () { self.compact(); } }, 'Compact')));
  };

  P.sendText = function (text) {
    if (this.busy) { toast('Chat is busy — try again when it is done', 'warn'); return false; }
    var previous = this.ta.value;
    this.ta.value = text;
    this.submit();
    if (this.ta.value === text) { this.ta.value = previous; return false; }
    return true;
  };

  P.compact = function () {
    if (this.attachments.length) return toast('Remove attachments before compacting', 'warn');
    var draft = this.ta.value;
    if (this.sendText('/compact')) { this.ta.value = draft; this.autosize(); }
  };

  // ------------------------------------------------------------ one chat opens others (a "reference" chat)
  // each prompt gets its own new chat in the same project (opened in the background, its first message
  // sent as soon as it is connected) — a fresh, small conversation per task instead of one long one
  P.spawnChats = function (list) {
    var project = this.info.spec.project || undefined;
    var n = 0;
    var next = function (i) {
      if (i >= list.length) { toast(n + ' new chat' + (n === 1 ? '' : 's') + ' started', 'ok'); return Promise.resolve(n); }
      return SW.openSession({ kind: 'chat', project: project, provider: 'claude' }, { background: true }).then(function (tab) {
        if (tab && tab.isChat) { tab.queueSend(list[i]); n++; }
        return next(i + 1);
      });
    };
    return next(0);
  };

  // Claude of this chat started a chat itself (MCP tool chats/start_chat, see CHATS_MCP_PY in server.py):
  // its tab opens in the background on the key the tool gave; the server sends its prompt (once, on one device)
  P.openSpawned = function (txt) {
    var m = /\[sw-spawn:([0-9a-f]{16})\]/.exec(txt || '');
    if (!m) return null;
    var t = /^Chat [0-9a-f]{16} started \("(.*)"\)/.exec(txt);
    this.showKids();
    var self = this;
    return Promise.resolve(SW.openSession({ kind: 'chat', project: this.info.spec.project || undefined, relay: m[1], spawn: true,
      title: '↳ ' + (t ? t[1] : 'chat') }, { background: true })).then(function (tab) { self.nest(tab); return tab; });
  };

  // the tree this chat belongs to: every chat with its state and cost; a click opens / shows its tab
  var TREE_MARK = { working: '…', opening: '…', done: '✓', waiting: '?', closed: '■' };
  P.treeMenu = function (anchor) {
    var self = this, r = anchor ? anchor.getBoundingClientRect() : { left: 80, top: 80 };
    if (this.codex) {
      var children = this.codexChildren || new Map(), seen = new Set(), rows = [];
      function add(child, depth) {
        if (seen.has(child.id)) return;
        seen.add(child.id);
        rows.push({ label: '↳ '.repeat(depth) + (child.prompt || child.id.slice(0, 8)) + ' · ' + child.status,
          action: function () { SW.openModal({ title: child.status, body: h('div', { dir: 'auto' },
            h('b', null, child.prompt || child.id), h('p', null, child.message || 'No result yet')) }); } });
        children.forEach(function (c) { if (c.parent === child.id) add(c, depth + 1); });
      }
      children.forEach(function (c) { if (!children.has(c.parent)) add(c, 1); });
      children.forEach(function (c) { add(c, 1); });
      return SW.showMenu(r.left, r.top, rows.length ? rows : [{ label: 'No subagents yet', disabled: true }]);
    }
    return api('GET', 'sessions/' + this.id + '/tree').then(function (t) {
      var items = [{ label: 'Tree spent $' + Number(t.cost || 0).toFixed(2) + (t.budget > 0 ? ' of $' + Number(t.budget).toFixed(2) : ''), disabled: true }];
      (t.nodes || []).forEach(function (n) {
        var st = String(n.state || ''), mark = TREE_MARK[st.split(' ')[0]] || '';
        var here = n.key === (self.info.spec || {}).relay;
        items.push({ label: new Array(n.depth + 1).join('   ') + (mark ? mark + ' ' : '') + (n.title || (n.depth ? 'chat' : 'top chat')) +
          (here ? ' (this chat)' : '') + (st ? ' · ' + st.replace(/ \(.*$/, '') : '') + ' · $' + Number(n.cost || 0).toFixed(2) + (n.model ? ' · ' + n.model : ''),
          disabled: here, action: function () { self.showTreeChat(n); } });
      });
      if (items.length < 3) items.push({ label: 'This chat has not started any chats', disabled: true });
      SW.showMenu(r.left, r.top, items);
      return t;
    }).catch(fail);
  };

  // the panel above the chat box: every chat of the tree with its state and cost, refreshed while one works
  P.showKids = function () {
    if (this.treeEl) this.treeEl.classList.remove('hidden');
    this.hasKids = true;
    var self = this;
    clearTimeout(this.kidsTimer);
    this.kidsTimer = setTimeout(function () { self.refreshKids(); }, 300);   // the card is written by now; replays call it often
  };

  P.refreshKids = function () {
    var self = this;
    clearTimeout(this.kidsTimer);
    if (this.closed || !this.kidsEl) return Promise.resolve(null);
    return api('GET', 'sessions/' + this.id + '/tree').then(function (t) {
      if (self.closed) return t;
      var live = self.renderKids(t);
      if (self.waitKids && self.phaseKind === 'work') self.setPhase('work', waitPhase(self));
      self.kidsLive = live;
      self.el.classList.toggle('busy', self.busy || live);
      if (!live) self.wakeForKids(t);
      self.kidsTimer = setTimeout(function () { self.refreshKids(); }, live ? 5000 : 60000);
      return t;
    }).catch(function () { if (!self.closed) self.kidsTimer = setTimeout(function () { self.refreshKids(); }, 15000); });
  };

  // its chats finished after its turn ended ("I'll wait for them…"): nothing would tell it, so the app asks it
  // to read their reports (the server lets only one device do it, once per set of chats)
  var KIDS_DONE_ASK = 'The chats you started have finished: %s. Read their reports (chat_answer) and give me one combined answer.';
  P.wakeForKids = function (t) {
    var self = this, me = (this.info.spec || {}).relay;
    var mine = ((t && t.nodes) || []).find(function (n) { return n.key === me; }), depth = mine ? mine.depth : 0;
    var todo = ((t && t.nodes) || []).filter(function (n) {
      return n.depth === depth + 1 && !n.readAt && /^(done|closed \(finished)/.test(n.state || '');
    });
    var sig = todo.map(function (n) { return n.key; }).sort().join(',');
    if (!todo.length || this.busy || this.conn !== 'online' || sig === this.wokeSig) return Promise.resolve(false);
    this.wokeSig = sig;
    return api('POST', 'sessions/' + this.id + '/tree-wake').then(function (r) {
      if (!r || !r.wake || self.busy) return false;
      return self.sendText(KIDS_DONE_ASK.replace('%s', (r.titles || []).map(function (x) { return '“' + x + '”'; }).join(', ')));
    }).catch(function () { self.wokeSig = ''; return false; });
  };

  // returns true while a chat of the tree still works (opening / working / waiting)
  P.renderKids = function (t) {
    var self = this, me = (this.info.spec || {}).relay;
    var mine = ((t && t.nodes) || []).find(function (n) { return n.key === me; }), depth = mine ? mine.depth : 0;
    var nodes = ((t && t.nodes) || []).filter(function (n) { return n.key !== me; });
    nodes.forEach(function (n) { if (n.depth === depth + 1 && n.state !== 'planned') self.nest(self.openTreeTab(n.key)); });   // my chats live inside me, not as tabs
    this.kidsEl.classList.toggle('hidden', !nodes.length);
    this.kidNodes = nodes;
    if (!nodes.length) { this.kidsEl.replaceChildren(); return false; }
    var cnt = { working: 0, need: 0, idle: 0, done: 0, next: 0 };
    nodes.forEach(function (n) { cnt[kidState(n).group]++; });
    var live = cnt.working + cnt.need;
    var head = h('div', { class: 'ag-head', title: 'Show / hide the list', onclick: function () {
      self.kidsFold = !self.kidsFold; self.kidsEl.classList.toggle('fold', !!self.kidsFold);
    } }, (self.kidsFold ? '▸ ' : '▾ ') + (cnt.next ? (nodes.length - cnt.next) + ' of ' : '') + nodes.length + (nodes.length === 1 ? ' chat' : ' chats') + (cnt.next ? ' started' : '') + ' · ' +
      ['working', 'need', 'idle', 'done', 'next'].filter(function (g) { return cnt[g]; }).map(function (g) { return cnt[g] + ' ' + KID_GROUP[g]; }).join(' · ') + ' · $' +
      Number(t.cost || 0).toFixed(2) + (t.budget > 0 ? ' of $' + Number(t.budget).toFixed(2) : ''));
    this.kidsEl.classList.toggle('fold', !!this.kidsFold);
    this.kidsEl.replaceChildren.apply(this.kidsEl, [head].concat(nodes.map(function (n) {
      var ks = kidState(n);
      return h('div', { class: 'ag kid ' + ks.group, title: ks.tip, onclick: ks.group === 'next' ? null : function () { self.showTreeChat(n); } },
        h('span', { class: 'kid-ind' }, new Array(Math.max(0, n.depth || 0)).join('  ') + (n.depth > 1 ? '↳ ' : '')),
        ks.spin ? h('i', { class: 'spin' }) : h('span', { class: 'kid-mark' }, ks.mark),
        h('b', { dir: 'auto' }, n.title || 'chat'), h('span', { class: 'kid-st' }, ks.label),
        h('span', { class: 'ag-last' }, ks.more),
        n.model ? h('span', { class: 'ag-type' }, n.model) : null,
        h('span', { class: 'ag-time' }, '$' + Number(n.cost || 0).toFixed(2)));
    })));
    return live > 0;
  };

  // what a chat of the tree is doing, in words: label (coloured by group), detail, tooltip
  var KID_GROUP = { working: 'working', need: 'need you', idle: 'not started', done: 'done', next: 'planned' };
  function kidState(n) {
    var st = String(n.state || ''), k = st.split(' ')[0], now = Date.now() / 1000;
    var short = function (sec) { return fmtDur(Math.max(0, sec) * 1000).replace(/ \d+s$/, ''); };
    var quiet = n.quiet > 0 ? 'last output ' + short(n.quiet) + ' ago' : '';
    var started = n.at > 0 ? 'started ' + short(now - n.at) + ' ago' : '';
    if (k === 'planned') return { group: 'next', mark: '○', label: 'planned', more: n.after ? 'starts after “' + n.after + '”' : 'starts later', tip: 'Claude will start it when the step before it is done' };
    if (k === 'opening') return { group: 'working', spin: true, label: 'starting', more: started, tip: 'Its tab is opening and its prompt is being sent' };
    if (k === 'working') return { group: 'working', spin: true, label: 'working', more: [quiet, started].filter(Boolean).join(' · '), tip: 'Claude is working on it — click to watch' };
    if (k === 'waiting') return { group: 'need', mark: '!', label: 'needs you', more: 'a permission or a question', tip: 'It waits for your answer in its tab — click to open it' };
    if (k === 'not') return { group: 'idle', mark: '○', label: 'not started', more: 'click to start it', tip: 'No app was open when it was created, so its prompt was never sent — click to open it and send it' };
    if (k === 'done') return { group: 'done', mark: '✓', label: 'done', more: n.readAt > 0 ? 'report read ' + short(now - n.readAt) + ' ago' : 'report not read yet', tip: 'Finished — click to see its answer' };
    if (k === 'closed') return { group: 'done', mark: '■', label: 'closed', more: /finished/.test(st) ? 'finished' : 'stopped before it finished', tip: 'Its Claude has stopped — click to see the conversation' };
    return { group: 'idle', mark: '?', label: k || 'unknown', more: '', tip: st };
  }

  P.openTreeTab = function (key) {
    return (SW.S.tabs || []).find(function (t) { return t.isChat && !t.gone && t.info.spec && t.info.spec.relay === key; }) || null;
  };

  P.nest = function (tab) {
    if (tab && SW.nestTab && !tab.nestParent) SW.nestTab(tab, this);
  };

  // shown inside its parent chat: a bar on top with Minimize (back to the parent)
  P.setNest = function (parent) {
    if (this.nestBar) { this.nestBar.remove(); this.nestBar = null; }
    if (!parent) return;
    var self = this;
    this.nestBar = h('div', { class: 'nest-bar' },
      h('button', { class: 'btn sm', title: 'Back to the chat that started this one', onclick: function () { SW.activate(self.nestParent || parent); } }, '⌄ Minimize'),
      h('span', { class: 'nest-path', dir: 'auto' }, (parent.info.title || 'chat').replace(/^↳ /, '') + '  ›  ' + (this.info.title || 'chat').replace(/^↳ /, '')));
    this.pane.insertBefore(this.nestBar, this.pane.firstChild);
  };

  P.showTreeChat = function (n) {
    var self = this, open = this.openTreeTab(n.key);
    if (open) { if (n.depth > 0) this.nest(open); SW.activate(open); return Promise.resolve(open); }
    var spec = { kind: 'chat', project: this.info.spec.project || undefined, relay: n.key, title: '↳ ' + (n.title || 'chat') };
    if (/^not opened/.test(n.state || '')) spec.spawn = true;   // never started: the server claims its prompt and sends it
    return Promise.resolve(SW.openSession(spec)).then(function (tab) { self.nest(tab); return tab; });
  };

  P.queueSend = function (text) {
    this.autoSend = String(text || '').trim();
    if (this.stateSeen && this.conn === 'online') this.sendQueued();
  };

  P.sendQueued = function () {
    if (this.stateSeen === false || this.historyFailed || (this.pendingStarter && this.starterWaitingForLink) || !this.autoSend || this.busy || this.watching || (this.codex && this.setupState === 'checking')) return;
    var text = this.autoSend, starter = this.ta.value.trim();
    this.autoSend = '';
    this.ta.value = starter ? starter + '\n\n' + text : text;
    if (this.codex && this.setupState !== 'ready') { this.autosize(); return; }
    this.submit();
  };

  P.handoff = function () {
    if (this.handoffWait || this.busy) return;
    if (this.attachments.length || this.conn !== 'online' || this.codex && this.setupState !== 'ready') {
      toast('Reconnect and remove attachments before requesting a summary', 'warn'); return;
    }
    var keep = this.ta.value;
    if (this.sendText(HANDOFF_ASK)) { this.handoffWait = true; this.handoffKeep = keep; }
  };

  P.finishHandoff = function (summary) {
    var self = this, keep = this.handoffKeep || '';
    this.handoffWait = false;
    this.handoffKeep = '';
    if (!String(summary || '').trim()) { this.ta.value = keep; this.autosize(); toast('No summary came back — the conversation stays as it is', 'warn'); return; }
    this.handoffText = 'Continue the work from my previous conversation. Its summary:\n\n' + String(summary).trim() + '\n\n' + (keep.trim() ? keep.trim() + '\n' : '');
    api('POST', 'sessions/' + this.id + '/new-chat').then(function (info) { self.info = info; self.focus(); })
      .catch(function (e) { self.ta.value = self.handoffText; self.autosize(); self.handoffText = ''; fail(e); });
  };

  // appends the rules once (a marker line), to CLAUDE.md in the project's root
  P.leanRules = function () {
    var key = encodeURIComponent(this.info.spec.project || '~');
    var write = function (old, mtime) {
      if (old.indexOf(LEAN_MARK) >= 0) { toast('CLAUDE.md already has the token-saving rules', 'ok'); return null; }
      var text = old ? old.replace(/\s*$/, '\n\n') + LEAN_RULES : LEAN_RULES;
      return api('POST', 'fs/' + key + '/write', { path: 'CLAUDE.md', text: text, mtime: mtime || '', force: !old })
        .then(function () { toast('Token-saving rules added to CLAUDE.md — new chats follow them', 'ok'); });
    };
    api('GET', 'fs/' + key + '/read?path=CLAUDE.md').then(function (d) {
      if (typeof d.text !== 'string') throw new Error('CLAUDE.md is not a text file');
      return write(d.text, d.mtime);
    }, function (e) {
      if (!/not a file/.test(e.message || '')) throw e;     // a real error: never overwrite blindly
      return write('', '');
    }).catch(fail);
  };

  P.newChat = function () {
    var self = this;
    var go = function () { api('POST', 'sessions/' + self.id + '/new-chat').then(function (info) { self.info = info; self.focus(); }).catch(fail); };
    if (this.busy) SW.confirmDlg((this.who || 'Claude') + ' is working. Start a new conversation anyway?', 'New conversation', true).then(function (ok) { if (ok) go(); });
    else go();
  };

  P.historyMenu = function (anchor) {
    var self = this;
    if (this.agent) return SW.historyDialog(this.info.spec.project, this.agent);
    SW.pickClaudeSession(this.info.spec.project, function (sid, title) {
      SW.openSession({ kind: 'chat', project: self.info.spec.project, resume: sid, title: title ? 'Claude · ' + title : '' });
    }, anchor);
  };

  P.menu = function (x, y, extra, target) {
    var self = this, Snd = window.SWSound, read = [];
    if (Snd && window.speechSynthesis) {
      var here = this.speechAt(target);
      if (Snd.isReading()) read.push({ label: 'Stop reading', action: function () { Snd.stopReading(); } });
      else if (here) read.push({ label: 'Read aloud', action: function () { self.readAloud(here); } });
      else if (this.lastSpeech) read.push({ label: 'Read the last answer aloud', action: function () { self.readAloud(self.lastSpeech); } });
    }
    SW.showMenu(x, y, read.concat([
      { label: 'Rename…', action: function () { SW.renameTab(self); } },
      this.codex && this.projectRules ? { label: 'Project rules · ' + this.projectRules.length, action: function () {
        toast(self.projectRules.length ? 'Found at chat start: ' + self.projectRules.join(' · ') : 'No project rules found in the working folder at chat start.', 'ok');
      } } : null,
      { label: 'New conversation', action: function () { self.newChat(); } },
      this.agent && !this.codex ? null : { label: 'Continue in a new chat (with a summary)', action: function () { self.handoff(); } },
      this.agent && !this.codex ? null : { label: 'Compact this conversation', action: function () { self.compact(); } },
      this.agent ? null : { label: 'Add token-saving rules to CLAUDE.md', action: function () { self.leanRules(); } },
      { label: 'Past conversations…', action: function () { self.historyMenu(); } },
      this.agent && !this.codex ? null : { label: 'Chat tree…', action: function () { self.treeMenu(self.treeEl && !self.treeEl.classList.contains('hidden') ? self.treeEl : null); } },
      this.agent === 'codex-server' && !S.web ? { label: 'Connect to this computer…', action: function () { self.connectPC(); } } : null,
      { label: 'Restart ' + this.who + ' (same conversation)', action: function () { self.restart(); } },
      { label: 'Copy whole conversation', action: function () { navigator.clipboard.writeText(self.msgs.innerText).then(function () { toast('Copied', 'ok'); }).catch(fail); } },
      this.agent ? null : { label: 'Open in Claude’s text terminal (TUI)', action: function () { SW.claudeInTerminal(self.info.spec.project, self.sessionId || self.info.spec.resume || '', self.info.title.replace(/^Claude · /, '')); } },
      '-',
      { label: 'Close', k: 'Alt+W', action: function () { SW.closeTab(self); } }
    ]).concat(extra || SW.layoutItemsFor(self)));
  };

  P.dispose = function () {
    SW.clearApprovalDock(this);
    hideTip();
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.kidsTimer);
    if (this.voice) this.voice.destroy();
    if (window.SWSound && window.SWSound.isReading() && this.msgs.querySelector('.rl-read.on')) window.SWSound.stopReading();
    if (this.ws) try { this.ws.close(); } catch (e) { /* ignore */ }
    this.el.remove();
    this.pane.remove();
  };

  // back to this window: the message box of the chat you are in shows at once
  window.addEventListener('focus', function () {
    ((SW.S && SW.S.tabs) || []).forEach(function (t) { if (t.isChat && t.updateAway) t.updateAway(); });
  });

  // running Claude sessions as a tree: a chat that started others first (with its kids count), each
  // started chat right under its parent (depth). Parents come before lone chats; order kept otherwise.
  function runTree(list) {
    var byRelay = {}, kids = {};
    list.forEach(function (x) { if (x.relay) byRelay[x.relay] = x; });
    list.forEach(function (x) { if (x.parent && byRelay[x.parent] && x.parent !== x.relay) (kids[x.parent] = kids[x.parent] || []).push(x); });
    var out = [], seen = {};
    function add(x, depth) {
      if (seen[x.sessionId + ':' + x.relay]) return;
      seen[x.sessionId + ':' + x.relay] = 1;
      var k = (x.relay && kids[x.relay]) || [];
      out.push({ x: x, depth: depth, kids: k.length });
      k.forEach(function (c) { add(c, depth + 1); });
    }
    var roots = list.filter(function (x) { return !(x.parent && byRelay[x.parent] && x.parent !== x.relay); });
    roots.filter(function (x) { return x.relay && kids[x.relay]; }).forEach(function (x) { add(x, 0); });
    roots.forEach(function (x) { add(x, 0); });
    list.forEach(function (x) { add(x, 0); });      // a loop in the cards: still listed
    return out;
  }

  window.SWChat = { ChatTab: ChatTab, markdown: markdown, fmtTime: fmtTime, runTree: runTree };
})();

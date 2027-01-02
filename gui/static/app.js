/* Simab Workspace — tabs, terminals, split sections, projects. Plain JS, no build step. */
'use strict';
(function () {

  // ------------------------------------------------------------------ helpers
  var $ = function (s, el) { return (el || document).querySelector(s); };

  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k === 'value') el.value = v;
        else if (k.indexOf('on') === 0 && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (typeof v === 'boolean' && k in el) el[k] = v;
        else el.setAttribute(k, v === true ? '' : v);
      });
    }
    var kids = Array.prototype.slice.call(arguments, 2);
    (function add(list) {
      list.forEach(function (c) {
        if (c === null || c === undefined || c === false) return;
        if (Array.isArray(c)) add(c);
        else el.append(c instanceof Node ? c : String(c));
      });
    })(kids);
    return el;
  }

  var FA_RE = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/;
  function faNum(n) { return String(n); }
  function debounce(fn, ms) { var t; return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms); }; }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  // whole transfer: percent · size so far / total · time left · items
  function progressLabel(pr) {
    var bits = [pr.percent + '%'];
    if (pr.totalBytes) bits.push(fmtBytes(pr.bytes) + ' / ' + fmtBytes(pr.totalBytes));
    if (pr.eta != null) bits.push(fmtEta(pr.eta) + ' left');
    bits.push(pr.files + '/' + pr.totalFiles + ' items');
    return bits.join(' · ');
  }
  function fmtEta(sec) {
    if (sec < 60) return '<1 min';
    if (sec < 3600) return Math.round(sec / 60) + ' min';
    var hr = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return hr + ' h' + (m ? ' ' + m + ' min' : '');
  }
  function fmtBytes(b) { var u = ['B', 'KB', 'MB', 'GB'], i = 0; while (b >= 1024 && i < 3) { b /= 1024; i++; } return (i ? b.toFixed(1) : b) + ' ' + u[i]; }

  // ------------------------------------------------------------------ token + api
  var token = '';
  var tm = location.hash.match(/t=([A-Za-z0-9_\-]+)/);
  // extra windows (tabs moved to a second monitor): #w=<window id>&take=<tab ids to bring along>
  var wm = location.hash.match(/[#&]w=([a-z0-9]{4,16})/);
  var km = location.hash.match(/[#&]take=([a-f0-9,]+)/);
  var WID = wm ? wm[1] : (sessionStorage.getItem('sw-win') || '');
  var TAKE = km ? km[1].split(',').filter(Boolean) : [];
  // a window made by dragging a tab out stays dark until its tab is in, then fades in (no half-drawn page)
  if (TAKE.length && document.documentElement) {
    document.documentElement.classList.add('tear-wait');
    setTimeout(tearIn, 2500);
  }
  function tearIn() {
    var de = document.documentElement;
    if (!de || !de.classList.contains('tear-wait')) return;
    de.classList.remove('tear-wait'); de.classList.add('tear-in');
    setTimeout(function () { de.classList.remove('tear-in'); }, 400);
  }
  if (wm) sessionStorage.setItem('sw-win', WID);
  if (tm) {
    token = tm[1];
    sessionStorage.setItem('sw-token', token);
  } else {
    token = sessionStorage.getItem('sw-token') || '';
  }
  if (tm || wm || km) history.replaceState(null, '', location.pathname);
  function wkey(k) { return WID ? k + ':' + WID : k; }      // each window keeps its own layout

  function api(method, path, body, signal) {
    var opts = { method: method, headers: { 'X-Token': token, 'X-SW': '1' }, credentials: 'same-origin' };
    if (signal) opts.signal = signal;
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return fetch('/api/' + path, opts).catch(function (error) {
      if (signal && signal.aborted) throw error;
      // the app's background service is not reachable (stopped, crashed, WSL shut down…)
      connectionLost();
      var e = new Error('The app is not reachable — reconnecting…');
      e.offline = true;
      throw e;
    }).then(function (r) {
      if (connLost) connectionBack();
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401) { if (d.login) showLogin(); else staleWindow(); }
        if (!r.ok) { var er = new Error(d.error || ('HTTP ' + r.status)); er.status = r.status; throw er; }
        return d;
      });
    });
  }

  // Lost connection: one clear notice (not a toast per request), retry until it is back.
  var connLost = null;
  function connectionLost() {
    if (connLost || staleShown) return;
    connLost = S.web ? h('div', { class: 'conn-lost' }, h('b', null, 'Lost connection.'), ' Reconnecting…')
      : h('div', { class: 'conn-lost' }, h('b', null, 'Lost connection to the app.'),
      ' Reconnecting… If it does not come back, start it again: Start menu → ', h('i', null, 'Simab Workspace'),
      ', or run ', h('kbd', null, 'simabworkspace gui'), '.');
    document.body.append(connLost);
    (function poll() {
      if (!connLost) return;
      fetch('/api/ping', { headers: { 'X-Token': token, 'X-SW': '1' }, credentials: 'same-origin' }).then(function (r) {
        if (r.status === 401) { connectionBack(); if (S.web) showLogin(); else staleWindow(); return; }
        if (r.ok) { connectionBack(); return; }
        setTimeout(poll, 2000);
      }).catch(function () { setTimeout(poll, 2000); });
    })();
  }
  function connectionBack() {
    if (!connLost) return;
    connLost.remove();
    connLost = null;
    if (typeof refreshProjects === 'function') { refreshProjects(); refreshStatus(true); }
    S.tabs.forEach(function (t) { if (t.ws && t.ws.readyState > 1 && !t.closed && !t.gone && t.connect) t.connect(); });
  }

  // A connection can die without the browser noticing (a phone that slept, a CDN in between
  // that keeps its own side open): a quiet tab pings; no answer within PING_WAIT → it is
  // treated as dropped and the tab's normal reconnect runs.
  var PING_QUIET = 15000, PING_WAIT = 10000;
  function heartbeat() {
    var now = Date.now();
    (S.tabs || []).forEach(function (t) {
      var ws = t.ws;
      if (!ws || ws.readyState !== 1 || t.closed || t.gone) return;
      if (t.pingAt && (t.lastRx || 0) < t.pingAt) {
        if (now - t.pingAt > PING_WAIT) dropWs(t);
        return;
      }
      if (now - (t.lastRx || 0) > PING_QUIET) {
        t.pingAt = now;
        try { ws.send('{"t":"p"}'); } catch (e) { dropWs(t); }
      }
    });
  }
  function dropWs(t) {
    var ws = t.ws, oc = ws.onclose;
    t.pingAt = 0;
    ws.onclose = null;
    ws.onmessage = null;
    try { ws.close(); } catch (e) { /* already closed */ }
    if (oc) oc.call(ws);
  }
  setInterval(heartbeat, 2000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) heartbeat(); });
  window.addEventListener('online', heartbeat);

  // Web version: sign in with an SSH user and password of an allowed server.
  var loginShown = false;
  function showLogin() {
    if (loginShown) return;
    loginShown = true;
    fetch('/api/web-info', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).catch(function () { return {}; }).then(function (info) {
      var host = h('input', { class: 'inp mono', value: info.host || '', placeholder: 'server address', autocomplete: 'off', spellcheck: 'false' });
      var port = h('input', { class: 'inp mono', value: info.port || '22', placeholder: '22', inputmode: 'numeric' });
      var user = h('input', { class: 'inp mono', placeholder: 'user', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false' });
      var pw = h('input', { class: 'inp', type: 'password', placeholder: 'password', autocomplete: 'current-password' });
      var err = h('div', { class: 'add-err hidden' });
      var go = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in');
      var code = h('input', { class: 'inp mono', placeholder: '123456', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' });
      var codeField = h('div', { class: 'field hidden' }, h('label', null, 'Code from your authenticator app'), code);
      var fixed = (info.hosts || []).length === 1;
      function submit(e) {
        e.preventDefault();
        if (!user.value.trim()) { user.focus(); return; }
        if (!pw.value) { pw.focus(); return; }
        go.disabled = true; go.textContent = 'Signing in…'; err.classList.add('hidden');
        fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-SW': '1' },
          body: JSON.stringify({ host: host.value.trim(), port: port.value.trim(), user: user.value.trim(), password: pw.value, code: code.value.trim() }) })
          .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var x = new Error(d.error || ('HTTP ' + r.status)); x.code = d.code; throw x; } }); })
          .then(function () { reloadPage(); })
          .catch(function (e2) {
            go.disabled = false; go.textContent = 'Sign in'; err.textContent = e2.message; err.classList.remove('hidden');
            if (e2.code) { codeField.classList.remove('hidden'); code.value = ''; code.focus(); return; }    // the password was right
            pw.value = ''; pw.focus();
          });
      }
      var form = h('form', { class: 'login', onsubmit: submit },
        h('div', { class: 'login-brand' }, 'simab', h('span', null, 'workspace')),
        h('div', { class: 'muted login-sub' }, 'Sign in with your SSH user on the server.'),
        fixed ? h('div', { class: 'login-host mono' }, info.host + (info.port && info.port !== '22' ? ':' + info.port : '')) :
          h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', null, 'Server'), host),
            h('div', { class: 'field', style: 'flex:0 0 80px' }, h('label', null, 'SSH port'), port)),
        h('div', { class: 'field' }, h('label', null, 'User'), user),
        h('div', { class: 'field' }, h('label', null, 'Password'), pw),
        codeField, err, go,
        h('div', { class: 'muted login-note' }, 'The password is only used to sign in; it is not stored.'));
      document.body.replaceChildren(h('div', { class: 'login-wrap' }, form));
      setTimeout(function () { user.focus(); }, 50);
    });
  }

  // PWA: the browser offers to install the web version as an app.
  var installEvt = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; });
  window.addEventListener('appinstalled', function () { installEvt = null; toast('Installed — open it from your home screen', 'ok'); });
  function standalone() { return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function installApp() {
    if (installEvt) { installEvt.prompt(); installEvt = null; return; }
    var ios = /iPad|iPhone|Macintosh/.test(navigator.userAgent || '') && 'ontouchend' in document;
    var md = openModal({ title: 'Install as an app', size: 'sm', body: h('div', { class: 'install-help' },
      ios ? h('p', null, 'In Safari: tap Share, then “Add to Home Screen”.')
        : h('p', null, 'In Chrome: open the ⋮ menu, then “Install app” (or “Add to Home screen”).'),
      h('p', { class: 'muted' }, 'If Chrome does not offer it: this server uses its own certificate, so install it once on the device — ',
        h('a', { href: '/simab-server.crt', download: 'simab-server.crt' }, 'download the certificate'),
        ', then Settings → Security → Encryption & credentials → Install a certificate → CA certificate. Reload this page afterwards.')),
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')] });
  }
  function registerWorker() {
    if (!S.web || !('serviceWorker' in navigator) || location.protocol !== 'https:') return;
    navigator.serviceWorker.addEventListener('message', function (e) {
      var tab = e.data && e.data.sw === 'open-tab' && S.tabs.find(function (t) { return t.id === e.data.tab; });
      if (tab) activate(tab);
    });
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* untrusted certificate: no offline copy, still works */ });
  }

  // ---- phone notifications (Web Push): Claude finished / needs you, even with the page closed
  function pushSupported() {
    return S.web && location.protocol === 'https:' && 'serviceWorker' in navigator && window.PushManager && window.Notification;
  }
  function pushSub() {
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription().then(function (sub) { return { reg: reg, sub: sub }; }); });
  }
  function pushEnable() {
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('Notifications are blocked for this site — allow them in the browser settings');
      return api('GET', 'push');
    }).then(function (info) {
      if (!info.available) throw new Error('Notifications are not available here');
      return pushSub().then(function (x) {
        var key = Uint8Array.from(atob(info.key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((info.key.length + 3) % 4)), function (c) { return c.charCodeAt(0); });
        return x.sub || x.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      });
    }).then(function (sub) {
      var ua = navigator.userAgent || '';
      var device = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
      return api('POST', 'push', { subscription: sub.toJSON ? sub.toJSON() : sub, device: device + (/Mobile/.test(ua) ? ' phone' : '') });
    });
  }
  function pushDisable() {
    return pushSub().then(function (x) {
      if (!x.sub) return null;
      var ep = x.sub.endpoint;
      return x.sub.unsubscribe().catch(function () {}).then(function () { return api('POST', 'push/remove', { endpoint: ep }); });
    });
  }
  function pushRow() {
    if (!S.web) return null;
    var btn = h('button', { class: 'btn sm' }, '…');
    var test = h('button', { class: 'btn sm hidden', onclick: function () {
      api('POST', 'push/test').then(function (d) { toast(d.sent ? 'Sent — lock the screen to see it' : 'Could not send', d.sent ? 'ok' : 'warn'); }).catch(fail);
    } }, 'Test');
    var state = h('span', { class: 'muted' });
    var on = false;
    function show(v, note) {
      on = v;
      btn.textContent = v ? 'Turn off' : 'Turn on';
      btn.disabled = false;
      test.classList.toggle('hidden', !v);
      state.textContent = note || (v ? 'on for this device' : 'off');
    }
    if (!pushSupported()) {
      btn.disabled = true; btn.textContent = 'Turn on';
      state.textContent = location.protocol !== 'https:' ? 'needs https' : 'not supported by this browser (on iPhone: add to Home Screen first)';
    } else {
      pushSub().then(function (x) { show(!!x.sub && Notification.permission === 'granted'); }).catch(function () { show(false); });
      btn.addEventListener('click', function () {
        btn.disabled = true;
        (on ? pushDisable().then(function () { show(false); }) : pushEnable().then(function () { show(true); toast('Notifications on for this device', 'ok'); }))
          .catch(function (e) { show(on); fail(e); });
      });
    }
    return h('div', { class: 'svc' }, h('span', null, 'Notifications on this device', h('br'), h('small', { class: 'muted' }, 'When Claude finishes or needs you, with the page closed — '), state), h('span', { style: 'display:flex;gap:6px' }, test, btn));
  }

  // ---- web sign-in security: two-step codes (authenticator app) and signed-in devices
  function accountRows() {
    if (!S.web) return null;
    var totpState = h('span', { class: 'muted' }, '…');
    var totpBtn = h('button', { class: 'btn sm', disabled: true }, '…');
    var devList = h('div', { class: 'devices' });
    var othersBtn = h('button', { class: 'btn sm hidden' }, 'Sign out the others');
    function ago(t) { var m = Math.round((Date.now() / 1000 - t) / 60); return !t ? '' : m < 2 ? 'now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; }
    function render(d) {
      totpState.textContent = d.totp ? 'on — a code is asked at sign-in' : 'off';
      totpBtn.textContent = d.totp ? 'Turn off' : 'Set up';
      totpBtn.disabled = false;
      totpBtn.onclick = function () { (d.totp ? totpOff : totpSetup)(load); };
      if (!d.devices) return;
      devList.replaceChildren.apply(devList, d.devices.map(function (x) {
        return h('div', { class: 'dev' }, h('span', { class: 'grow' }, x.device + (x.current ? ' · this device' : ''), h('br'),
          h('small', { class: 'muted mono' }, x.ip + ' · ' + ago(x.last))),
          x.current ? null : h('button', { class: 'btn sm', onclick: function () { api('POST', 'account/signout', { id: x.id }).then(render).catch(fail); } }, 'Sign out'));
      }));
      othersBtn.classList.toggle('hidden', d.devices.filter(function (x) { return !x.current; }).length < 2);
    }
    othersBtn.onclick = function () { api('POST', 'account/signout', { id: 'others' }).then(render).catch(fail); };
    function load() { api('GET', 'account').then(render).catch(function () { totpState.textContent = 'not available'; }); }
    load();
    return h('div', null,
      h('div', { class: 'svc' }, h('span', null, 'Two-step sign-in', h('br'), h('small', { class: 'muted' }, 'A code from an authenticator app too — '), totpState), totpBtn),
      h('div', { class: 'svc' }, h('span', null, 'Signed-in devices'), othersBtn), devList);
  }
  // ---- Share on your domain in the sidebar: each link of a project on the internet, who uses it,
  // who asks (Ask me); a click opens shareDialog. S.share = GET share (+ live), S.shareSt = GET share/status.
  var SHARE_WHO = { private: 'only you', ask: 'asks you', public: 'anyone' };
  var SHARE_DOT = { on: ['on', 'Open now'], 'port-off': ['warn', 'Your computer is connected, but nothing runs on this port'], 'pc-off': ['off', 'Your computer is not connected'] };
  function shareKey(x) { return x.slug + '/' + x.name; }
  function shareLive(x, what) {
    var l = (S.share && S.share.live) || {};
    return (l[what] || []).filter(function (a) { return a.t === shareKey(x); });
  }
  function loadShare(status) {
    api('GET', 'share').then(function (d) { S.share = d; renderProjects(); }).catch(function () {});
    if (status) api('GET', 'share/status').then(function (d) { S.shareSt = d.status || {}; renderProjects(); }).catch(function () {});
  }
  var shareTick = 0;
  setTimeout(function () { loadShare(true); }, 2500);
  setInterval(function () { if (!document.hidden) loadShare(++shareTick % 2 === 0); }, 30000);
  function shareCount(name) { return String(((S.share && S.share.shares) || []).filter(function (x) { return x.project === name; }).length || ''); }
  function shareLines(p) {
    if (!S.share || !S.share.shares) return [];
    return S.share.shares.filter(function (x) { return x.project === p.name; }).map(function (x) {
      var st = SHARE_DOT[(S.shareSt || {})[shareKey(x)]] || ['off', 'Checking…'];
      var online = shareLive(x, 'active').length, asks = shareLive(x, 'asks').length;
      return h('div', { class: 'cmd share-line', title: (x.urls[0] || '') + '\n→ ' + (x.tls ? 'https' : 'http') + '://localhost:' + x.port + ' on your computer\n' + st[1] + '\nclick: manage',
        onclick: function () { shareDialog(x); } },
        h('span', { class: 'ic share-dot ' + st[0] }, '●'), h('span', { class: 'nm' }, '⇡ ' + x.name + ' → :' + x.port),
        asks ? h('span', { class: 'share-ask', title: asks + ' waiting for your answer' }, asks + ' ?') : null,
        online ? h('span', { class: 'tag', title: online + ' using it now' }, online + ' online') : null,
        h('span', { class: 'tag' }, SHARE_WHO[x.access] || ''),
        (S.shareSt || {})[shareKey(x)] === 'on' ? h('button', { class: 'icon-btn dev-stop', title: 'Stop what runs on :' + x.port,
          onclick: function (e) { e.stopPropagation(); sharePortStop(x); } }, '■') : null);
    });
  }
  // The program behind a shared port: its dev server (output + stop) if the workspace started it, else stop only.
  function shareDev(x) {
    var C = window.SWComputers;
    return ((S.web ? S.remoteBg : S.localBg) || []).filter(function (d) {
      return d.state === 'running' && (d.urls && d.urls.length ? d.urls : d.url ? [d.url] : []).some(function (u) { return C && C.portOf(u) === String(x.port); });
    })[0];
  }
  function sharePortStop(x) {
    var C = window.SWComputers;
    return confirmDlg('Stop what runs on :' + x.port + ' on your computer?').then(function (ok) {
      if (!ok) return;
      var go = S.web ? C.ensureUnlock().then(function (u) { return u && api('POST', 'pc/remote-portstop', { port: x.port }); })
        : api('POST', 'pc/portstop', { port: x.port });
      return go.then(function (r) { if (!r) return; toast(':' + x.port + ' stopped', 'ok'); loadShare(true); if (S.web) C.webPoll(); else C.poll(); });
    }).catch(fail);
  }
  function shareProgram(x, st) {
    var d = shareDev(x), C = window.SWComputers;
    if (d) return h('div', { class: 'share-acts' }, h('span', { class: 'muted share-sub grow' }, 'Runs as ' + d.name + (d.devName ? ' on ' + d.devName : '')),
      h('button', { class: 'btn sm', onclick: function () { C.devLog(d); } }, '▤ Output'),
      h('button', { class: 'btn sm danger', onclick: function () { sharePortStop(x); } }, '■ Stop'));
    if (st !== 'on') return null;
    return h('div', { class: 'share-acts' }, h('span', { class: 'muted share-sub grow' }, 'Started outside the workspace — its output is not here. Start it with ▶ a run command to see it.'),
      h('button', { class: 'btn sm danger', onclick: function () { sharePortStop(x); } }, '■ Stop'));
  }
  // Edit of a shared port in its dialog: the port and whether it speaks HTTPS (the link stays the same).
  // which computer a shared port runs on: "" = the project's computer (Commands run on…), else one device
  var sharePcs = null;
  function loadSharePcs() {
    return api('GET', 'pc/devices').then(function (d) { sharePcs = (d && d.devices) || []; return sharePcs; }, function () { return sharePcs || []; });
  }
  function sharePcName(id) {
    var d = (sharePcs || []).filter(function (x) { return x.id === id; })[0];
    return d ? d.name || id : id ? 'a removed computer' : '';
  }
  // only my connected computers that have the project's files (+ the one chosen before, marked)
  function sharePcSelect(value, project) {
    var sel = h('select', { class: 'inp', title: 'The computer whose localhost:PORT is opened' }, h('option', { value: '' }, 'The project’s computer'));
    function fill(all) {
      var v = sel.value || value || '';
      var pr = S.projects && S.projects.filter(function (x) { return x.name === project(); })[0];
      var list = (all || []).filter(function (d) {
        return d.id === v || (d.online && (!pr || !Array.isArray(pr.pcs) || pr.pcs.indexOf(d.id) >= 0));
      });
      sel.replaceChildren.apply(sel, [h('option', { value: '' }, 'The project’s computer')].concat(list.map(function (d) {
        return h('option', { value: d.id }, (d.name || d.id) + (d.online ? '' : ' · off'));
      })));
      if (v && !list.some(function (d) { return d.id === v; })) sel.append(h('option', { value: v }, 'a removed computer'));
      sel.value = v;
    }
    fill(sharePcs || []);
    loadSharePcs().then(fill);
    sel.refill = function () { fill(sharePcs || []); };
    return sel;
  }
  function shareOnWhere(x) { return x.pc ? 'on ' + sharePcName(x.pc) : 'on the project’s computer'; }

  function shareEditRow(cur, done) {
    var port = h('input', { class: 'inp mono', type: 'number', min: 1, max: 65535, value: String(cur.port) });
    var tls = h('input', { type: 'checkbox' });
    tls.checked = !!cur.tls;
    var pc = sharePcSelect(cur.pc || '', function () { return cur.project; });
    return h('div', { class: 'share-edit' },
      h('div', { class: 'share-edit-row' }, h('div', { class: 'field' }, h('label', null, 'Port'), port), h('div', { class: 'field' }, h('label', null, 'Computer'), pc),
        h('label', { class: 'muted', title: 'The port itself speaks https:// (like https://localhost:6000)' }, tls, ' The port speaks HTTPS')),
      h('div', { class: 'share-acts' }, h('button', { class: 'btn sm', onclick: done }, 'Cancel'),
        h('button', { class: 'btn sm primary', onclick: function () {
          api('POST', 'share/port', Object.assign({}, cur, { port: port.value, tls: tls.checked, pc: pc.value, on: true }))
            .then(function () { cur.port = parseInt(port.value, 10); cur.tls = tls.checked; cur.pc = pc.value; toast('Saved', 'ok'); done(); }).catch(fail);
        } }, 'Save')));
  }
  function shareDialog(x) {
    var box = h('div', { class: 'share-dlg' });
    var md = openModal({ title: x.project + ' · ' + x.name + ' on the internet', body: box,
      foot: [h('button', { class: 'btn danger', onclick: function () {
        confirmDlg('Stop sharing ' + x.name + '?').then(function (ok) {
          if (!ok) return;
          api('POST', 'share/port', { slug: x.slug, name: x.name, on: false }).then(function () { md.close(); loadShare(); }).catch(fail);
        });
      } }, 'Stop sharing'), h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')] });
    var url = x.urls[0] || '', editing = false;
    function ago(t) { var m = Math.round((Date.now() / 1000 - t) / 60); return m < 1 ? 'now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; }
    function answer(a, ans) {
      var p = S.web ? api('POST', 'account/share/answer', { id: a.id, answer: ans }) : api('POST', 'pc/guest', { id: a.id, answer: ans });
      p.then(function () { toast(ans === 'deny' ? 'Not let in' : 'Let in', 'ok'); loadShare(); setTimeout(draw, 600); }).catch(fail);
    }
    function draw() {
      var cur = ((S.share && S.share.shares) || []).filter(function (y) { return shareKey(y) === shareKey(x); })[0] || x;
      var st = SHARE_DOT[(S.shareSt || {})[shareKey(x)]] || ['off', 'Checking…'];
      var WHO = [['private', 'Only me', 'Only you, signed in to the workspace'], ['ask', 'Ask me', 'Others wait while your phone / computer asks you'],
        ['public', 'Anyone', 'Anyone with the link, no question']];
      var seg = h('div', { class: 'seg' }, WHO.map(function (a) {
        return h('button', { class: 'seg-b' + (cur.access === a[0] ? ' on' : ''), title: a[2], onclick: function () {
          if (cur.access === a[0]) return;
          api('POST', 'share/port', Object.assign({}, cur, { access: a[0], on: true })).then(function () { cur.access = a[0]; loadShare(); draw(); toast('Saved', 'ok'); }).catch(fail);
        } }, a[1]);
      }));
      var asks = shareLive(x, 'asks'), online = shareLive(x, 'active'), guests = shareLive(x, 'guests');
      function section(title, n, rows, empty) {
        return h('div', { class: 'share-sec' }, h('div', { class: 'share-sec-h' }, h('span', null, title), h('span', { class: 'share-n' + (n ? ' some' : '') }, String(n))),
          n ? h('div', { class: 'share-rows' }, rows) : h('div', { class: 'share-empty' }, empty));
      }
      function person(main, sub, btns) {
        return h('div', { class: 'share-row' }, h('div', { class: 'grow' }, h('div', null, main), h('div', { class: 'muted mono share-sub' }, sub)), btns || null);
      }
      box.replaceChildren(
        h('div', { class: 'share-head' },
          h('div', { class: 'share-url mono' }, url || 'No link yet — the web version has not said its apps address'),
          h('div', { class: 'share-to' }, h('span', { class: 'share-pill ' + st[0] }, '● ' + st[1]),
            h('span', { class: 'muted mono' }, '→ ' + (cur.tls ? 'https' : 'http') + '://localhost:' + cur.port + ' ' + shareOnWhere(cur))),
          url ? h('div', { class: 'share-acts' },
            h('a', { class: 'btn sm', href: url, target: '_blank', rel: 'noopener' }, 'Open ↗'),
            h('button', { class: 'btn sm', onclick: function () { if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast('Link copied', 'ok'); }, fail); } }, 'Copy link'),
            h('button', { class: 'btn sm', onclick: function () { editing = !editing; draw(); } }, 'Edit')) : null),
        editing ? shareEditRow(cur, function () { editing = false; loadShare(true); draw(); }) : '',
        shareProgram(cur, (S.shareSt || {})[shareKey(x)]) || '',
        h('div', { class: 'share-who-row' }, h('span', { class: 'share-lbl' }, 'Who can open it'), seg,
          h('div', { class: 'muted share-sub' }, (WHO.filter(function (a) { return a[0] === cur.access; })[0] || WHO[0])[2])),
        section('Asking now', asks.length, asks.map(function (a) {
          return person(a.label, a.ip + ' · ' + ago(a.at), h('div', { class: 'share-btns' },
            h('button', { class: 'btn sm', onclick: function () { answer(a, 'deny'); } }, 'Deny'),
            h('button', { class: 'btn sm primary', onclick: function () { answer(a, 'hour'); } }, '1 hour'),
            h('button', { class: 'btn sm primary', onclick: function () { answer(a, 'day'); } }, '24 hours'),
            h('button', { class: 'btn sm primary', onclick: function () { answer(a, 'always'); } }, 'Always')));
        }), cur.access === 'ask' ? 'Nobody is waiting.' : 'Only with “Ask me”: people without your sign-in ask here.'),
        section('Online now', online.length, online.map(function (a) {
          return person(a.label + ' · ' + ({ you: 'you', guest: 'let in by you', anyone: 'public link' }[a.who] || a.who),
            a.ip + ' · since ' + ago(a.since) + ' · last ' + ago(a.last));
        }), 'Nobody used it in the last 5 minutes.'),
        section('Let in', guests.length, guests.map(function (g) {
          return person(g.label, g.ip + ' · ' + (g.exp ? 'until ' + new Date(g.exp * 1000).toLocaleString() : 'until you revoke it'),
            h('button', { class: 'btn sm', onclick: function () { api('POST', 'share/revoke', { id: g.id }).then(function () { toast(S.web ? 'Revoked' : 'Revoked — takes effect within 30 s', 'ok'); loadShare(); setTimeout(draw, 600); }).catch(fail); } }, 'Revoke'));
        }), 'Nobody.'));
    }
    draw();
    loadShare(true);
    var t = setInterval(function () { if (!document.body.contains(box)) { clearInterval(t); return; } loadShare(); setTimeout(draw, 800); }, 5000);
  }

  // ---- Settings in tabs: every "sec" heading starts a tab (a rail on the left, a row on a phone)
  function settingsTabs(groups) {
    var rail = h('div', { class: 'set-rail' }), panes = h('div', { class: 'set-pane' });
    var search = h('input', { class: 'inp set-search', type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings' });
    var empty = h('div', { class: 'set-empty hidden', role: 'status' }, 'No matching settings. Try another word.');
    var saved = localStorage.getItem('sw-set-tab') || '';
    var selected = Math.max(0, groups.findIndex(function (g) { return g.title === saved; }));
    function show() {
      var words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      var matches = 0;
      groups.forEach(function (g, i) {
        if (g.access && !g.allowed) return;
        var visible = !words.length && i === selected;
        g.cards.forEach(function (card) {
          var text = (g.title + ' ' + card.textContent + ' ' + (card.dataset.keywords || '')).toLowerCase();
          var hit = words.every(function (word) { return text.includes(word); });
          card.classList.toggle('hidden', !hit);
          if (words.length && hit) visible = true;
        });
        g.button.classList.toggle('active', !words.length && visible);
        g.button.classList.toggle('matched', !!words.length && visible);
        g.pane.classList.toggle('hidden', !visible);
        if (!visible) return;
        matches++;
        var login = g.pane.querySelector('.codex-admin');
        if (login) login.refresh();
        var versionBox = g.pane.querySelector('.codex-version');
        if (versionBox) versionBox.refresh();
        var panel = g.pane.querySelector('.service-panel');
        if (panel && !panel.closest('.setting-card').classList.contains('hidden') &&
            (!panel.childNodes.length || !words.length)) panel.refresh(false);
      });
      empty.classList.toggle('hidden', !!matches);
      panes.scrollTop = 0;
    }
    groups.forEach(function (g, i) {
      if (!i || groups[i - 1].category !== g.category) rail.append(h('div', { class: 'set-category' }, g.category));
      g.button = h('button', { class: 'set-tab', onclick: function () {
        selected = i; search.value = ''; localStorage.setItem('sw-set-tab', g.title); show();
      } }, actionIcon(g.icon), g.title);
      if (g.access) {
        var slot = h('div', { style: 'display:contents' });
        var paneSlot = h('div', { style: 'display:contents' });
        panes.append(paneSlot);
        rail.append(slot);
        g.access.then(function (allowed) {
          if (allowed) {
            g.allowed = true;
            slot.append(g.button);
            paneSlot.append(g.pane);
          } else if (selected === i) selected = 0;
          show();
        });
      } else rail.append(g.button);
      g.pane = h('div', { class: 'set-group hidden' }, h('div', { class: 'set-title' }, g.title), g.cards);
      if (!g.access) panes.append(g.pane);
    });
    panes.append(empty);
    search.addEventListener('input', show);
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; show(); }
    });
    show();
    return h('div', { class: 'set-tabs' }, h('div', { class: 'set-nav' }, search, rail), panes);
  }

  // ---- Share on your domain: ports of your computer at https://DOMAIN/<project>/<name> (server.py "share")
  // Add a share: from Settings or from a project's ⋯ menu in the sidebar (project preset).
  function shareAddDialog(project, done) {
    var proj = h('select', { class: 'inp' }, (S.projects || []).map(function (p) { return h('option', { value: p.name }, p.name); }));
    if (project) proj.value = project;
    var name = h('input', { class: 'inp mono', placeholder: 'front' });
    var port = h('input', { class: 'inp mono', type: 'number', min: 1, max: 65535, placeholder: '3001' });
    var tls = h('input', { type: 'checkbox' }), who = 'private', pc = sharePcSelect('', function () { return proj.value; });
    var WHO = [['private', 'Only me', 'Only you, signed in to the workspace'], ['ask', 'Ask me', 'Others wait while your phone / computer asks you'],
      ['public', 'Anyone', 'Anyone with the link, no question']];
    var hint = h('div', { class: 'muted share-sub' }), seg = h('div', { class: 'seg' });
    function drawSeg() {
      seg.replaceChildren.apply(seg, WHO.map(function (a) { return h('button', { class: 'seg-b' + (who === a[0] ? ' on' : ''), onclick: function () { who = a[0]; drawSeg(); } }, a[1]); }));
      hint.textContent = WHO.filter(function (a) { return a[0] === who; })[0][2];
    }
    drawSeg();
    var base = S.share && S.share.base;
    var preview = h('div', { class: 'share-url mono' });
    function prev() { preview.textContent = base ? base + '/' + (proj.value || '<project>') + '/' + (name.value || '<name>') : ''; }
    proj.addEventListener('change', function () { prev(); pc.refill(); }); name.addEventListener('input', prev); prev();
    function field(label, el) { return h('div', { class: 'field' }, h('label', null, label), el); }
    var md = openModal({ title: 'Share a port', size: 'sm', body: h('div', { class: 'share-dlg' },
      h('div', { class: 'muted share-sub' }, 'Open a port of your computer from anywhere, while your computer is on and the port runs.'),
      project ? null : field('Project', proj),
      project ? shareProjList(project, function () { md.close(); }) : null,
      h('div', { class: 'share-add-row' }, field('Name', name), field('Port', port)),
      field('Computer', pc),
      h('label', { class: 'muted', title: 'The port itself speaks https:// (like https://localhost:6000)' }, tls, ' The port speaks HTTPS'),
      h('div', { class: 'share-who-row' }, h('span', { class: 'share-lbl' }, 'Who can open it'), seg, hint),
      base ? preview : null),
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: function () {
          api('POST', 'share/port', { project: proj.value, name: name.value, port: port.value, access: who, tls: tls.checked, pc: pc.value, on: true })
            .then(function (d) { md.close(); toast('Shared', 'ok'); loadShare(true); if (done) done(d); }).catch(fail);
        } }, 'Share')] });
    setTimeout(function () { name.focus(); }, 50);
  }
  // What this project shares already (the ⋯ menu dialog): name → port, link, Manage.
  function shareProjList(project, close) {
    var mine = ((S.share && S.share.shares) || []).filter(function (x) { return x.project === project; });
    if (!mine.length) return null;
    return h('div', { class: 'share-rows share-proj' }, h('div', { class: 'share-lbl' }, 'Shared now'), mine.map(function (x) {
      var url = x.urls && x.urls[0] || '';
      return h('div', { class: 'share-row share-item' },
        h('div', { class: 'grow' },
          h('div', null, h('b', null, x.name), h('span', { class: 'muted mono share-sub' }, '  → :' + x.port + (x.pc ? ' · ' + sharePcName(x.pc) : ''))),
          url ? h('a', { class: 'mono share-sub share-link', href: url, target: '_blank', rel: 'noopener' }, url) : null),
        h('span', { class: 'tag' }, SHARE_WHO[x.access] || ''),
        h('button', { class: 'btn sm', onclick: function () { close(); shareDialog(x); } }, 'Manage'));
    }));
  }
  function shareRows() {
    var doms = h('div', { class: 'muted share-sub' }), ports = h('div', { class: 'share-rows' }), guests = h('div', { class: 'share-rows' });
    function render(d) {
      S.share = Object.assign({}, S.share || {}, d);
      doms.replaceChildren(d.base ? h('span', null, 'Links: ', h('span', { class: 'mono' }, d.base + '/<project>/<name>'))
        : h('span', null, 'The links appear here once the server’s admin sets the apps address (web version: --share-domain).'));
      ports.replaceChildren.apply(ports, d.shares.length ? d.shares.map(function (x) {
        var url = x.urls[0] || '';
        var st = SHARE_DOT[(S.shareSt || {})[shareKey(x)]] || ['off', 'Checking…'];
        return h('div', { class: 'share-row share-item' },
          h('span', { class: 'share-dot ' + st[0], title: st[1] }, '●'),
          h('div', { class: 'grow' },
            h('div', null, h('b', null, x.project + ' · ' + x.name), h('span', { class: 'muted mono share-sub' }, '  → ' + (x.tls ? 'https' : 'http') + '://localhost:' + x.port + (x.pc ? ' · ' + sharePcName(x.pc) : ''))),
            url ? h('a', { class: 'mono share-sub share-link', href: url, target: '_blank', rel: 'noopener' }, url) : null),
          h('span', { class: 'tag' }, SHARE_WHO[x.access] || ''),
          h('button', { class: 'btn sm', onclick: function () { shareDialog(x); } }, 'Manage'),
          h('button', { class: 'btn sm', title: 'Stop sharing', onclick: function () { api('POST', 'share/port', { slug: x.slug, name: x.name, on: false }).then(function (d) { render(d); loadShare(); }).catch(fail); } }, '✕'));
      }) : [h('div', { class: 'share-empty' }, 'Nothing shared yet.')]);
    }
    function renderGuests(d) {
      var g = d.guests || [];
      guests.replaceChildren.apply(guests, g.length ? [h('div', { class: 'share-lbl' }, 'Let in by you')].concat(g.map(function (x) {
        return h('div', { class: 'share-row' }, h('div', { class: 'grow' }, h('div', null, x.t + ' · ' + x.label),
          h('div', { class: 'muted mono share-sub' }, x.ip + ' · ' + (x.exp ? 'until ' + new Date(x.exp * 1000).toLocaleString() : 'until you revoke it'))),
          h('button', { class: 'btn sm', onclick: function () { api('POST', 'account/share/revoke', { id: x.id }).then(renderGuests).catch(fail); } }, 'Revoke'));
      })) : []);
    }
    function load() {
      if (!sharePcs) loadSharePcs().then(function () { if (S.share && S.share.shares) render(S.share); });
      api('GET', 'share').then(render).catch(function (e) { doms.replaceChildren(h('span', null, e.message || 'not available')); });
      api('GET', 'share/status').then(function (d) { S.shareSt = d.status || {}; api('GET', 'share').then(render).catch(function () {}); }).catch(function () {});
      if (S.web) api('GET', 'account/share').then(renderGuests).catch(function () {});
    }
    load();
    return h('div', { class: 'share-set' },
      h('div', { class: 'muted share-sub' }, 'Open ports of your computer from anywhere. The apps address shows only these ports — never your workspace. Also in each project’s ⋯ menu.'),
      doms, ports,
      h('div', { class: 'share-acts' },
        h('button', { class: 'btn sm primary', onclick: function () { shareAddDialog('', load); } }, '+ Share a port'),
        h('button', { class: 'btn sm', onclick: load }, 'Check again')),
      guests);
  }
  function totpSetup(done) {
    api('POST', 'account/totp/setup').then(function (d) {
      var code = h('input', { class: 'inp mono', placeholder: '123456', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6' });
      var md = openModal({ title: 'Two-step sign-in', size: 'sm', body: [
        h('p', null, '1. Scan this code with an authenticator app (Google Authenticator, Microsoft Authenticator, 2FAS…):'),
        h('img', { class: 'totp-qr', src: window.SWQR ? SWQR.dataUrl(d.uri) : '', alt: 'QR code' }),
        h('p', { class: 'muted' }, 'or ', h('a', { href: d.uri }, 'open it in the app'), ', or type the key:'),
        h('div', { class: 'mono totp-key' }, d.secret.replace(/(.{4})/g, '$1 ').trim()),
        h('p', null, '2. Enter the code it shows:'), code],
        foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: function () {
            api('POST', 'account/totp', { code: code.value.trim(), on: true }).then(function () { md.close(); toast('Two-step sign-in is on', 'ok'); done(); }).catch(fail);
          } }, 'Turn on')] });
    }).catch(fail);
  }
  function totpOff(done) {
    promptDlg('Code from your authenticator app, to turn two-step sign-in off', '').then(function (c) {
      if (!c) return;
      api('POST', 'account/totp', { code: c.trim(), on: false }).then(function () { toast('Two-step sign-in is off', 'ok'); done(); }).catch(fail);
    });
  }

  function logout() {
    fetch('/api/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-SW': '1' } }).then(function () { reloadPage(); }, function () { reloadPage(); });
  }

  // The app was restarted (e.g. updated): this window's key no longer works.
  var staleShown = false;
  function staleWindow() {
    if (staleShown) return;
    staleShown = true;
    var el = h('div', { class: 'empty stale' }, h('div', { class: 'empty-inner' },
      h('p', { class: 'empty-title' }, 'This window is from an older run of the app'),
      h('p', { class: 'muted' }, 'The app was restarted (probably updated). Use the window that just opened, or run ', h('kbd', null, 'simabworkspace gui'), '. You can close this one.')));
    document.body.append(el);
  }

  // ------------------------------------------------------------------ state
  var S = {
    settings: {}, server: {}, projects: [], projectsKey: '', tabs: [], active: null,
    open: new Set(JSON.parse(localStorage.getItem('sw-open') || '[]').slice(-1)), projectView: 'all',
    cmdsOpen: new Set(JSON.parse(localStorage.getItem('sw-cmds-open') || '[]')),   // projects whose folded run commands are shown
    filter: '', status: {}, wsl: false, lastTabs: [], version: '', git: {}, docker: {}, tunnels: [], usage: null
  };

  var MONO = '"Geist Mono", "Noto Sans Arabic UI", ui-monospace, Menlo, Consolas, monospace';
  var THEME = {
    background: '#0c0e12', foreground: '#d6dbe3', cursor: '#c0caf5', cursorAccent: '#0c0e12',
    selectionBackground: '#33467c99',
    black: '#15161e', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68', blue: '#7aa2f7',
    magenta: '#bb9af7', cyan: '#7dcfff', white: '#a9b1d6',
    brightBlack: '#565f89', brightRed: '#ff899d', brightGreen: '#b9f27c', brightYellow: '#ffc777',
    brightBlue: '#8db0ff', brightMagenta: '#c7a9ff', brightCyan: '#a4daff', brightWhite: '#c0caf5'
  };

  function project(name) { return S.projects.find(function (p) { return p.name === name; }) || null; }

  // ------------------------------------------------------------------ project colours
  var PALETTE = ['#7aa2f7', '#9ece6a', '#e0af68', '#f7768e', '#bb9af7', '#7dcfff', '#ff9e64', '#73daca', '#e5c07b', '#c678dd', '#56b6c2', '#d19a66'];
  function autoColor(name) {
    var x = 0;
    for (var i = 0; i < name.length; i++) x = (x * 31 + name.charCodeAt(i)) >>> 0;
    return PALETTE[x % PALETTE.length];
  }
  function projectColor(name) {
    if (!name) return '';
    var p = project(name);
    return (p && p.color) || autoColor(name);
  }
  function applyAppearance() {
    var s = S.settings || {}, root = document.documentElement;
    root.setAttribute('data-theme', s.uiTheme || 'graphite');
    var fonts = { system: 'system-ui, "Noto Sans Arabic UI", sans-serif', mono: 'var(--mono)' };
    if (fonts[s.uiFont]) root.style.setProperty('--ui', fonts[s.uiFont]);
    else root.style.removeProperty('--ui');
    root.style.setProperty('--chat-font', (s.chatSize || 13) + 'px/' + ((s.chatLeading || 165) / 100) + ' var(--ui)');
  }

  // Account checks are on demand. A failed check is different from a signed-out account.
  var aiChecks = {};
  function codexState(r) {
    return ({ connected: 'Connected', login: 'Sign in required', missing: 'Not installed',
      unconfigured: 'Not configured', auth: 'Authentication failed', timeout: 'Timeout',
      model: 'Model unavailable' })[r.state] || 'Provider unavailable';
  }
  function checkAI(id, force) {
    var now = Date.now(), old = aiChecks[id];
    if (old && (old.pending || (!force && now - old.at < 60000))) return old.promise;
    var check = aiChecks[id] = { at: now, pending: true };
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 22000);
    check.promise = api('GET', id === 'claude' ? 'shared-login' : 'ai-status/' + id, undefined, controller.signal).then(function (r) {
      if (id !== 'claude') return r || {};
      return { state: r.using === 'shared' || r.own === 'live' && r.using !== 'none' ? 'connected' :
        r.using === 'none' || r.own === 'expired' ? 'login' : 'unknown' };
    }).catch(function () { return { state: 'unknown' }; }).then(function (r) {
      clearTimeout(timer);
      check.pending = false;
      check.at = Date.now();
      return controller.signal.aborted ? { state: 'timeout' } : r;
    });
    return check.promise;
  }
  function limitLabel(w) {
    var n = w.windowDurationMins;
    return n === 300 ? '5 hours' : n === 10080 ? 'Weekly' : n ? n + ' min' : 'Usage';
  }
  function limitRows(limits) {
    return ['primary', 'secondary'].map(function (k) {
      var w = limits && limits[k];
      if (!w || typeof w.usedPercent !== 'number') return null;
      var p = Math.max(0, Math.min(100, w.usedPercent));
      var reset = w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleString() : '';
      return h('div', { class: 'ai-limit' },
        h('div', null, limitLabel(w), h('b', null, p + '% used')),
        h('progress', { max: '100', value: String(p) }),
        reset ? h('small', { title: reset }, 'Reset · ' + reset) : null);
    }).filter(Boolean);
  }
  function servicePanel(provider, onRefresh) {
    var box = h('div', { class: 'service-panel' });
    function update(force) {
      box.replaceChildren(h('div', { class: 'service-title' }, provider === 'claude' ? 'Account' : 'Accounts & limits',
        h('button', { class: 'btn sm', onclick: function () { update(true); if (onRefresh) onRefresh(); } }, 'Refresh')));
      (provider === 'claude' ? ['claude'] : S.web ? ['server'] : ['local', 'server']).forEach(function (id) {
        var name = id === 'claude' ? 'Claude' : 'Codex';
        var badge = h('span', { class: 'ai-badge' }, 'Checking…');
        var extra = h('div');
        box.append(h('section', null, h('div', { class: 'service-name' }, actionIcon(providerIcon(name)),
          name + (id === 'local' ? ' · This computer' : ' · Server'), badge), extra));
        checkAI(id, force).then(function (r) {
          badge.className = 'ai-badge ' + (r.state || 'unknown');
          badge.textContent = id !== 'claude' ? codexState(r) : ({ connected: 'Signed in', login: 'Sign in required', missing: 'Not installed',
            unconfigured: 'Not configured' })[r.state] || 'Unavailable';
          if (id === 'claude') return;
          renderCodexUsage(id, r);
          var rows = limitRows(r.limits);
          if (r.provider) extra.append(h('small', null, [r.provider, r.model,
            Number.isFinite(r.ms) ? r.ms + ' ms' : ''].filter(Boolean).join(' · ')));
          Object.keys(r.remaining || {}).forEach(function (unit) {
            rows.push(h('div', null, r.remaining[unit].join(' / ') + ' ' + unit + ' remaining'));
          });
          if (!rows.length && r.state === 'connected') rows.push(h('div', null, 'No limits reported'));
          if (r.state === 'login') rows.push(h('small', null, id === 'server' ?
            'Server terminal · codex login --device-auth' : 'Local terminal · codex login'));
          rows.forEach(function (row) { extra.append(row); });
        });
      });
    }
    box.refresh = update;
    return box;
  }

  function tabPrefs(tab) {
    var key = 'sw-tab-style:' + tab.id;
    if (!tab.prefs) {
      try { tab.prefs = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (_) { tab.prefs = {}; }
    }
    return tab.prefs;
  }
  function arrangeTabs(g) {
    if (!g || !g.tabs.some(function (t) { return t.prefs && (t.prefs.pin || t.prefs.label); })) return;
    g.tabs.sort(function (a, b) {
      var x = tabPrefs(a), y = tabPrefs(b);
      return Number(!!y.pin) - Number(!!x.pin) || (x.label || '').localeCompare(y.label || '');
    });
    g.tabs.forEach(function (t) { if (t.el.parentNode === g.tabsEl) g.tabsEl.append(t.el); });
  }
  function setTabStyle(tab, patch) {
    Object.assign(tabPrefs(tab), patch);
    localStorage.setItem('sw-tab-style:' + tab.id, JSON.stringify(tab.prefs));
    paintTab(tab);
    arrangeTabs(tab.group);
    syncOrder();
    saveLayout();
  }
  function tabStyleItems(tab) {
    var pref = tabPrefs(tab);
    var others = S.tabs.filter(function (t) { return t !== tab && !t.nestParent && !tabPrefs(t).pin && t !== tab.nestParent; });
    return ['-', { label: pref.pin ? 'Unpin tab' : 'Pin tab', action: function () { setTabStyle(tab, { pin: !pref.pin }); } },
      { label: 'Tab colour…', action: function () {
        function choose(c) { md.close(); setTabStyle(tab, { color: c }); }
        var md = openModal({ title: 'Tab colour', size: 'sm', body: h('div', { class: 'swatches' }, PALETTE.map(function (c) {
          return h('button', { class: 'swatch', style: 'background:' + c, title: c, onclick: function () { choose(c); } });
        })), foot: [h('button', { class: 'btn', onclick: function () { choose(''); } }, 'Use project colour')] });
      } },
      { label: 'Tab group…', k: pref.label || '', action: function () {
        var labels = Array.from(new Set(tab.group.tabs.map(function (t) { return tabPrefs(t).label; }).filter(Boolean)));
        var input = h('input', { class: 'inp', value: pref.label || '', placeholder: 'New group name', dir: 'auto', maxlength: 30 });
        function join(label) { md.close(); setTabStyle(tab, { label: label.trim().slice(0, 30) }); }
        var md = openModal({ title: 'Tab group', size: 'sm', body: [input, h('div', { class: 'group-choices' }, labels.map(function (label) {
          return h('button', { class: 'btn sm', onclick: function () { join(label); } }, label);
        }))], foot: [h('button', { class: 'btn', onclick: function () { join(''); } }, 'Ungroup'),
          h('button', { class: 'btn primary', onclick: function () { join(input.value); } }, 'Apply')] });
      } },
      { label: 'Close others', disabled: !others.length, action: function () {
        confirmDlg('Close ' + others.length + ' other unpinned tabs? Running chats will keep working. Other processes in those tabs will stop.', 'Close', true).then(function (ok) {
          if (ok) others.forEach(function (t) { if (S.tabs.includes(t)) removeTab(t, t.isChat && t.busy ? 'keep' : true); });
        });
      } }];
  }

  function paintTab(tab) {
    var pref = tabPrefs(tab);
    var c = pref.color || projectColor(tab.info.spec.project);
    tab.el.classList.toggle('pinned', !!pref.pin);
    if (tab.groupBadge) {
      tab.groupBadge.textContent = pref.label || '';
      tab.groupBadge.classList.toggle('hidden', !pref.label);
    }
    if (c) tab.el.style.setProperty('--pc', c); else tab.el.style.removeProperty('--pc');
    tab.el.classList.toggle('colored', !!c);
    if (tab.pane) {
      if (c) tab.pane.style.setProperty('--pc', c); else tab.pane.style.removeProperty('--pc');
      tab.pane.classList.toggle('colored', !!c);            // a frame in the project's colour around the work
    }
  }
  function repaintTabs() { S.tabs.forEach(paintTab); }

  // The text every new Claude chat of a project starts with — the user writes their request after it.
  function starterDialog(p) {
    var ta = h('textarea', { class: 'inp starter-ta', rows: 10, dir: 'auto', spellcheck: 'false',
      placeholder: 'e.g. Read memory/README.md and the notes it points to first. Answer in Persian.' });
    ta.value = p.starter || '';
    function save(text) {
      api('POST', 'starter/' + encodeURIComponent(p.name), { text: text }).then(function (d) {
        p.starter = d.starter;
        md.close();
        toast(d.starter ? 'New chats in ' + p.name + ' start with it' : 'Starter message removed', 'ok');
        refreshProjects();
      }).catch(fail);
    }
    var md = openModal({ title: 'Starter message — ' + p.name, body: [
      h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:8px' },
        'Every new chat in this project starts with this text in the message box — you add your request after it and send. Not used when you continue a conversation.'),
      ta],
      foot: [p.starter ? h('button', { class: 'btn danger', onclick: function () { save(''); } }, 'Remove') : null, h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: function () { save(ta.value); } }, 'Save')].filter(Boolean) });
    setTimeout(function () { ta.focus(); }, 40);
  }

  // the name shown for a project: the user's own title, else its real name (which never changes)
  function pTitle(p) { return (p && (p.title || p.name)) || ''; }
  function renameProject(p) {
    promptDlg('Rename “' + pTitle(p) + '”', pTitle(p)).then(function (v) {
      if (v === null) return;
      api('POST', 'title/' + encodeURIComponent(p.name), { title: v }).then(function (d) {
        p.title = d.title;
        refreshProjects();
      }).catch(fail);
    });
  }

  function colorDialog(p) {
    var cur = p.color || '';
    function save(c) {
      api('POST', 'color/' + encodeURIComponent(p.name), { color: c }).then(function () { md.close(); refreshProjects(); }).catch(fail);
    }
    var custom = h('input', { type: 'color', value: cur || autoColor(p.name), title: 'Any colour', onchange: function () { save(custom.value); } });
    var md = openModal({
      title: 'Colour — ' + p.name, size: 'sm',
      body: [h('div', { class: 'swatches' }, PALETTE.map(function (c) {
        return h('button', { class: 'swatch' + (c === (cur || autoColor(p.name)) ? ' on' : ''), style: 'background:' + c, title: c, onclick: function () { save(c); } });
      }), h('label', { class: 'swatch custom', title: 'Pick any colour' }, '+', custom)),
        h('div', { class: 'muted', style: 'font-size:12px;margin-top:10px' }, 'Tabs of this project are marked with it.')],
      foot: [h('button', { class: 'btn', disabled: !cur, onclick: function () { save(''); } }, 'Automatic'),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')]
    });
  }
  function serverReady() { return !!(S.server && S.server.configured); }
  // Inline paths keep menu icons sharp at every scale and available offline.
  var iconPaths = {
    shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M8 12l3 3 5-6',
    start: 'M6 3l14 9-14 9z',
    bell: 'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4z M10 20q2 3 4 0',
    key: 'M14 13a6 6 0 1 0-3-3L3 18v3h4v-3h3z M16 7h1',
    person: 'M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-2a8 6 0 0 1 16 0v2z',
    translate: 'M2 5h12M8 2v3M5 8q2 5 7 7M12 5Q10 13 3 16M12 21l5-12 5 12M14 17h6',
    pin: 'M8 3h8M9 3v7l-4 4v1h14v-1l-4-4V3M12 15v6',
    services: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h2M6 17h2',
    fold: 'M6 3l6 6 6-6M6 21l6-6 6 6',
    attach: 'M20 11L11 20a6 6 0 0 1-8-8L13 2a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3L15 6',
    // OpenAI mark via Simple Icons v13 (CC0).
    codex: 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z',
    claude: 'M12 2v20M2 12h20M5 5l14 14M5 19L19 5M8 3l8 18M3 16l18-8',
    chat: 'M4 4h16v13H9l-5 4z M8 9h8m-8 4h5',
    terminal: 'M3 4h18v16H3z M7 9l3 3-3 3m6 0h4',
    files: 'M2 6h8l2 2h10v12H2z M2 10h20',
    code: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
    copy: 'M8 8h12v13H8z M15 5V3H4v13h1',
    savedMessages: 'M5 3h14v18l-7-5-7 5z M9 7h6 M9 11h4',
    git: 'M6 8v8m0-8a3 3 0 1 1 0-6 3 3 0 1 1 0 6m0 14a3 3 0 1 1 0-6 3 3 0 1 1 0 6m12-11a3 3 0 1 1 0-6 3 3 0 1 1 0 6m0 0q0 6-9 7',
    tasks: 'M3 6l2 2 4-5M3 16l2 2 4-5M12 7h9m-9 10h9',
    sync: 'M3 10a9 9 0 0 1 16-4l2 3m0-6v6h-6M21 14a9 9 0 0 1-16 4l-2-3m0 6v-6h6',
    history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2',
    network: 'M9 2h6v6H9zM2 16h6v6H2zm14 0h6v6h-6zM12 8v4m-7 4v-4h14v4',
    box: 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10',
    settings: 'M3 7h5m5 0h8M3 17h10m5 0h3M8 5h5v4H8zm5 10h5v4h-5z',
    edit: 'M4 15L16 3l5 5-12 12-6 1zM13 6l5 5',
    remove: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    star: 'M12 2l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z'
  };
  function actionIcon(name) {
    var path = iconPaths[name] || iconPaths.chat;
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
    if (name === 'codex') svg = svg.replace('fill="none" stroke="black"', 'fill="black" stroke="none"');
    return h('i', { class: 'action-icon ai-' + name, 'aria-hidden': 'true',
      style: '--glyph:url("data:image/svg+xml,' + encodeURIComponent(svg) + '")' });
  }
  function providerIcon(name) {
    if (/opencode/i.test(name)) return 'code';
    if (/gemini/i.test(name)) return 'star';
    if (/qwen/i.test(name)) return 'box';
    return /codex/i.test(name) ? 'codex' : /claude/i.test(name) ? 'claude' : 'chat';
  }

  function kindMark(spec) {
    if (spec.kind === 'chat' || spec.kind === 'claude') return ['✳', 'claude'];
    if (spec.kind === 'run') return ['▶', 'run'];
    if (spec.kind === 'sync-info' || spec.kind === 'sync-monitor') return ['⇅', ''];
    if (spec.kind === 'docker') return ['▣', 'server'];
    if (spec.kind === 'files') return ['▤', 'files'];
    if (spec.kind === 'tasks') return ['✓', 'files'];
    return ['›', spec.where === 'server' ? 'server' : 'local'];
  }

  // ------------------------------------------------------------------ toasts
  function toast(msg, type, opts) {
    opts = opts || {};
    var key = (type || '') + '|' + (typeof msg === 'string' ? msg : '');
    // the same message again: one toast with a ×N count instead of a pile
    var same = typeof msg === 'string' && Array.prototype.find.call($('#toasts').children, function (x) { return x._key === key; });
    if (same) {
      same._n = (same._n || 1) + 1;
      same.querySelector('.toast-n').textContent = '×' + same._n;
      if (same._timer) { clearTimeout(same._timer); same._timer = setTimeout(function () { same.remove(); }, same._ms); }
      return same;
    }
    var x = h('span', { class: 'toast-x', title: 'Close', 'aria-label': 'Close', onclick: function (e) { e.stopPropagation(); el.remove(); } });   // × drawn by CSS: textContent stays the message
    var el = h('div', { class: 'toast ' + (type || '') }, x, h('span', { class: 'toast-n' }), msg);
    el._key = key;
    el.addEventListener('click', function () { if (opts.onclick) opts.onclick(); el.remove(); });
    $('#toasts').append(el);
    el._ms = opts.timeout || (type === 'err' ? 7000 : 3500);
    if (!opts.sticky) el._timer = setTimeout(function () { el.remove(); }, el._ms);
    return el;
  }
  function fail(e) { if (e && e.offline) return; toast(e && e.message ? e.message : String(e), 'err'); }
  var approvalDock = null;
  document.addEventListener('visibilitychange', syncApprovalDock);
  function syncApprovalDock() {
    if (!approvalDock) return;
    var visible = 0;
    Array.prototype.forEach.call(approvalDock.children, function (slot) {
      var show = document.hidden || !slot._tab || S.active !== slot._tab;
      slot.classList.toggle('hidden', !show);
      var card = slot._card, anchor = card && card._approvalDockAnchor;
      if (show && card && card.parentNode !== slot) slot.append(card);
      else if (!show && card && anchor && anchor.parentNode && card.parentNode !== anchor.parentNode) anchor.parentNode.insertBefore(card, anchor);
      if (show) visible++;
    });
    approvalDock.classList.toggle('hidden', !visible);
  }
  function dockApproval(tab, card) {
    if (!card || !tab) return;
    if (!approvalDock) {
      approvalDock = h('div', { id: 'approval-dock', role: 'region', 'aria-label': 'Chat approval' });
      document.body.append(approvalDock);
    }
    var projectName = tab.info.spec && tab.info.spec.project || '';
    var chatName = tab.info.title || 'Chat';
    var slot = h('div', { class: 'approval-dock-item' },
      h('div', { class: 'approval-dock-head' },
        h('div', { class: 'approval-dock-context' }, h('span', { class: 'approval-dock-kicker' }, 'Approval needed'),
          h('b', { class: 'approval-dock-chat', dir: 'auto' }, chatName),
          h('span', { class: 'approval-dock-project', dir: 'auto' }, projectName ? 'Project · ' + projectName : 'No project')),
        h('button', { class: 'icon-btn', title: 'Open this chat', 'aria-label': 'Open this chat', onclick: function () { activate(tab); } }, '↗')));
    var anchor = h('span', { class: 'approval-dock-anchor hidden' });
    card.parentNode && card.parentNode.insertBefore(anchor, card);
    slot._tab = tab; slot._card = card;
    approvalDock.append(slot);
    card._approvalDockSlot = slot; card._approvalDockAnchor = anchor;
    syncApprovalDock();
  }
  function undockApproval(card) {
    var slot = card && card._approvalDockSlot;
    if (!slot) return;
    var anchor = card._approvalDockAnchor;
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(card, anchor);
    if (anchor) anchor.remove();
    slot.remove(); card._approvalDockSlot = null; card._approvalDockAnchor = null;
    if (approvalDock && !approvalDock.children.length) { approvalDock.remove(); approvalDock = null; }
    else syncApprovalDock();
  }
  function clearApprovalDock(tab) {
    if (!approvalDock) return;
    Array.prototype.slice.call(approvalDock.children).forEach(function (slot) {
      if (slot._tab === tab) undockApproval(slot._card);
    });
  }

  // ------------------------------------------------------------------ menus
  var menuEl = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; } }
  // ---- stars: starred commands / menu entries come first (kept in the settings, all devices)
  function starredList() { return (S.settings && S.settings.starred) || []; }
  function isStarred(key) { return starredList().indexOf(key) >= 0; }
  function toggleStar(key) {
    var list = starredList().slice(), i = list.indexOf(key);
    if (i >= 0) list.splice(i, 1); else list.push(key);
    S.settings.starred = list;
    api('POST', 'settings', { starred: list }).then(function (d) { if (d && d.settings) S.settings.starred = d.settings.starred; }).catch(fail);
  }
  function starBtn(key, after) {
    var on = isStarred(key);
    return h('span', { class: 'star' + (on ? ' on' : ''), title: on ? 'Unstar' : 'Star — show first',
      onmousedown: function (e) { e.stopPropagation(); },
      'aria-label': on ? 'Unstar' : 'Star',
      onclick: function (e) { e.stopPropagation(); e.preventDefault(); toggleStar(key); after(); } });   // ☆/★ drawn by CSS
  }
  function starKey(prefix, it) { return prefix + ':' + (it.id || it.label); }
  function starrable(it) { return it && it !== '-' && !it.header && it.label && it.action; }
  // starred entries in the order of the star list (the user's own order, changed by dragging)
  function starSort(prefix, arr) {
    var l = starredList();
    return arr.slice().sort(function (a, b) { return l.indexOf(starKey(prefix, a)) - l.indexOf(starKey(prefix, b)); });
  }
  // new order of the shown starred keys; the other keys keep their places in the list
  function setStarOrder(keys) {
    var list = starredList().slice(), slots = [];
    list.forEach(function (k, i) { if (keys.indexOf(k) >= 0) slots.push(i); });
    if (slots.length !== keys.length) return;
    var before = list.join('\n');
    slots.forEach(function (pos, j) { list[pos] = keys[j]; });
    if (list.join('\n') === before) return;
    S.settings.starred = list;
    api('POST', 'settings', { starred: list }).then(function (d) { if (d && d.settings) S.settings.starred = d.settings.starred; }).catch(fail);
  }
  // drag a starred row up / down among the starred rows of box (attribute data-star = key).
  // Mouse: the whole row; finger / pen: the ⠿ grip only (the list still scrolls).
  var starDragEnd = 0;
  function justDragged() { return Date.now() - starDragEnd < 400; }
  function dragStar(row, box, done) {
    row.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      var grip = !!(e.target && e.target.classList && e.target.classList.contains('grip'));
      if (e.pointerType && e.pointerType !== 'mouse' && !grip) return;
      if (grip && e.preventDefault) e.preventDefault();
      var sy = e.clientY, moved = false;
      function rows() { return Array.prototype.filter.call(box.children, function (c) { return c.classList.contains('starred'); }); }
      function move(ev) {
        if (ev.pointerId !== e.pointerId) return;
        if (!moved) {
          if (Math.abs(ev.clientY - sy) < 5) return;
          moved = true; row.classList.add('dragging'); document.body.classList.add('star-drag');
        }
        if (ev.preventDefault) ev.preventDefault();
        var rs = rows();
        for (var i = 0; i < rs.length; i++) {
          if (rs[i] === row) continue;
          var b = rs[i].getBoundingClientRect();
          if (ev.clientY >= b.top && ev.clientY < b.bottom) {
            box.insertBefore(row, ev.clientY < b.top + b.height / 2 ? rs[i] : rs[i].nextSibling);
            break;
          }
        }
      }
      function up(ev) {
        if (ev.pointerId !== e.pointerId) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (!moved) return;
        row.classList.remove('dragging'); document.body.classList.remove('star-drag');
        starDragEnd = Date.now();
        done(rows().map(function (r) { return r.getAttribute('data-star'); }));
      }
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  }

  function showMenu(x, y, items, opts) {
    closeMenu();
    var grouped = opts && opts.grouped, picker = opts && opts.picker;
    var el = h('div', { class: 'menu' + (grouped ? ' project-actions' : picker ? ' chat-picker' : '') });
    var section = el;
    var last = null;
    var star = opts && opts.star, orig = items;
    var top = star ? starSort(star, items.filter(function (it) { return starrable(it) && isStarred(starKey(star, it)); })) : [];
    if (top.length) items = [{ header: 'Starred' }].concat(top, ['-'], items.filter(function (it) { return top.indexOf(it) < 0; }));
    items.forEach(function (it) {
      if (!it) return;
      if (it === '-' && grouped) return;
      if (it === '-') { if (last && last !== '-') el.append(h('hr')); last = '-'; return; }
      last = it;
      if (it.header && grouped) {
        var summary = h('summary', { class: 'mh' }, actionIcon(it.icon || 'star'), it.header);
        section = h('details', { class: 'action-section', open: !el.children.length }, summary);
        section.addEventListener('toggle', function () {
          if (this.open && menuEl === el) position();
        });
        el.append(section);
        return;
      }
      if (it.header) { el.append(h('div', { class: 'mh' }, it.header)); return; }
      var onTop = top.indexOf(it) >= 0;                // in the Starred block (moved there, not repeated below)
      var b = h('button', { disabled: !!it.disabled, class: onTop ? 'starred' : null, 'data-star': onTop ? starKey(star, it) : null,
          onclick: function () { if (justDragged()) return; closeMenu(); it.action(); } },
        onTop && top.length > 1 ? h('span', { class: 'grip', title: 'Drag to reorder' }) : null,
        grouped || picker ? actionIcon(it.icon || providerIcon(it.label)) : null,
        it.label, it.k || (star && starrable(it)) ? h('span', { class: 'k' }, it.k || '') : null,
        star && starrable(it) ? starBtn(starKey(star, it), function () { showMenu(x, y, orig, opts); }) : null);
      if (onTop && top.length > 1) dragStar(b, section, function (keys) { setStarOrder(keys); showMenu(x, y, orig, opts); });
      section.append(b);
    });
    if (grouped) Array.from(el.children).forEach(function (group) {
      if (group.children.length === 1) group.remove();
    });
    if (el.lastChild && el.lastChild.tagName === 'HR') el.lastChild.remove();
    $('#menu-root').append(el);
    function position() {
      var r = el.getBoundingClientRect();
      el.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
      el.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
    }
    position();
    menuEl = el;
  }
  function menuAt(btn, items, opts) { var r = btn.getBoundingClientRect(); showMenu(r.left, r.bottom + 4, items, opts); }
  document.addEventListener('mousedown', function (e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('blur', closeMenu);

  // ------------------------------------------------------------------ modals
  var modalStack = [];
  function openModal(opts) {
    if (typeof compact === 'function' && compact()) closeDrawer();
    var overlay = h('div', { class: 'overlay' });
    var modal = h('div', { class: 'modal ' + (opts.size || '') },
      h('div', { class: 'modal-head' }, opts.title, h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: function () { close(); } }, '✕')),
      h('div', { class: 'modal-body' }, opts.body),
      opts.foot ? h('div', { class: 'modal-foot' }, opts.foot) : null);
    overlay.append(modal);
    // a question (opts.sticky) closes only by its answer: a touch beside it must not lose it
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay && !opts.sticky) close(); });
    $('#modal-root').append(overlay);
    var rec = { close: close, onclose: opts.onclose };
    modalStack.push(rec);
    function close() {
      var i = modalStack.indexOf(rec);
      if (i >= 0) modalStack.splice(i, 1);
      overlay.remove();
      if (rec.onclose) rec.onclose();
      if (!modalStack.length && S.active) S.active.focus();
    }
    setTimeout(function () {
      var f = modal.querySelector('[autofocus]') || modal.querySelector('input, textarea, select');
      if (f) f.focus();
    }, 30);
    return rec;
  }

  function confirmDlg(text, okLabel, danger) {
    return new Promise(function (resolve) {
      var done = false;
      var ok = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: function () { done = true; md.close(); resolve(true); } }, okLabel || 'OK');
      var md = openModal({
        title: 'Confirm', size: 'sm', body: h('div', null, text),
        foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), ok],
        onclose: function () { if (!done) resolve(false); }
      });
      setTimeout(function () { ok.focus(); }, 40);
    });
  }

  function promptDlg(title, value) {
    return new Promise(function (resolve) {
      var done = false;
      var inp = h('input', { class: 'inp', value: value || '', autofocus: true });
      var md;
      function ok() { done = true; md.close(); resolve(inp.value.trim()); }
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') ok(); });
      md = openModal({
        title: title, size: 'sm', body: inp,
        foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), h('button', { class: 'btn primary', onclick: ok }, 'Save')],
        onclose: function () { if (!done) resolve(null); }
      });
      setTimeout(function () { inp.select(); }, 40);
    });
  }

  // ------------------------------------------------------------------ terminal tab
  function estimateSize() {
    var t = S.active && S.active.term && S.active.opened ? S.active : S.tabs.find(function (x) { return x.term && x.opened; });
    if (t && t.term.cols > 20) return { cols: t.term.cols, rows: t.term.rows };
    var p = (L.focused ? L.focused.panesEl : $('#layout')).getBoundingClientRect();
    var fs = S.settings.fontSize || 13;
    return { cols: Math.max(40, Math.floor((p.width - 20) / (fs * 0.6))), rows: Math.max(10, Math.floor((p.height - 10) / (fs * 1.2 * 1.25))) };
  }

  function tabEl(tab) {
    var mk = kindMark(tab.info.spec);
    tab.ttlEl = h('span', { class: 'ttl' }, tab.info.title);
    tab.el = h('div', { class: 'tab', draggable: true },
      tab.groupBadge = h('span', { class: 'tab-label hidden', dir: 'auto' }),
      tab.info.spec.kind === 'chat' ? h('span', { class: 'k claude provider-mark',
        title: (tab.info.spec.agentName || tab.info.spec.agent || 'Claude') + ' · ' + (tab.info.spec.agent && tab.info.spec.agent !== 'codex-server' ? 'Computer' : 'Server') },
        actionIcon(providerIcon(tab.info.spec.agent || 'claude'))) : h('span', { class: 'k ' + mk[1] }, mk[0]), tab.ttlEl, h('i', { class: 'mark' }),
      h('button', { class: 'x', title: 'Close (Alt+W)', onclick: function (e) { e.stopPropagation(); closeTab(tab); } }, '×'));
    paintTab(tab);
    tab.el.addEventListener('click', function () { activate(tab); });
    tab.el.addEventListener('auxclick', function (e) { if (e.button === 1) { e.preventDefault(); closeTab(tab); } });
    tab.el.addEventListener('contextmenu', function (e) { e.preventDefault(); tabMenu(tab, e.clientX, e.clientY); });
    setupDrag(tab);
  }

  function Tab(info, size) {
    var self = this;
    this.id = info.id;
    this.info = info;
    this.alive = info.alive;
    this.exitCode = info.exitCode;
    this.opened = false;
    this.closed = false;
    this.gone = false;
    this.retry = 0;
    this.faOpen = false;
    this.faDismissed = false;
    this.history = [];
    this.histPos = -1;
    this.firstSnapshot = true;
    tabEl(this);

    this.host = h('div', { class: 'term-host' });
    this.faLines = h('div', { class: 'fa-lines' });
    this.fa = h('div', { class: 'fa-view hidden' },
      h('div', { class: 'fa-head' }, 'Persian reading view', h('span', { class: 'grow' }),
        h('button', { class: 'icon-btn', title: 'Close', onclick: function () { self.toggleFa(false); self.faDismissed = true; } }, '✕')),
      this.faLines);
    this.body = h('div', { class: 'pbody' }, this.host, this.fa);
    this.ta = h('textarea', { rows: 1, dir: 'auto', placeholder: 'Type here (Persian works), Enter to send · Esc back to terminal' });
    this.composer = h('div', { class: 'composer hidden' }, this.ta);
    this.ta.addEventListener('keydown', function (e) { self.composerKey(e); });
    this.ta.addEventListener('input', function () { self.ta.style.height = 'auto'; self.ta.style.height = Math.min(160, self.ta.scrollHeight + 2) + 'px'; });
    this.keybar = TOUCH.matches ? this.makeKeybar() : null;
    this.pane = h('div', { class: 'pane hidden-pane' }, this.body, this.composer, this.keybar);

    var st = S.settings;
    this.term = new Terminal({
      cols: size.cols, rows: size.rows,
      fontFamily: MONO, fontSize: st.fontSize || 13, lineHeight: 1.2, letterSpacing: 0,
      cursorBlink: true, cursorStyle: 'bar', allowProposedApi: true,
      scrollback: st.scrollback || 10000, theme: THEME, macOptionIsMeta: true,
      drawBoldTextInBrightColors: false, minimumContrastRatio: 1, smoothScrollDuration: 0
    });
    this.fit = new FitAddon.FitAddon();
    this.search = new SearchAddon.SearchAddon();
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon.WebLinksAddon(function (e, uri) { window.open(uri, '_blank'); }));
    try { this.term.loadAddon(new Unicode11Addon.Unicode11Addon()); this.term.unicode.activeVersion = '11'; } catch (e) { /* ignore */ }

    this.term.onData(function (d) {
      if (!self.alive) { if (d === '\r') self.restart(); return; }
      if (self.ctrlArmed && d.length === 1) {
        var c = d.toUpperCase().charCodeAt(0);
        if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
        self.armCtrl(false);
      }
      self.send({ t: 'i', d: d });
    });
    this.term.onResize(function (sz) { self.send({ t: 'r', c: sz.cols, r: sz.rows }); });
    this.term.onBell(function () { self.onBell(); });
    this.term.onSelectionChange(function () {
      if (S.settings.copyOnSelect && self.term.hasSelection()) {
        var t = self.term.getSelection();
        if (t && navigator.clipboard) navigator.clipboard.writeText(t).catch(function () {});
      }
    });
    this.term.attachCustomKeyEventHandler(function (e) { return self.keyFilter(e); });
    this.host.addEventListener('contextmenu', function (e) { e.preventDefault(); tabMenu(self, e.clientX, e.clientY); });

    this.scheduleFa = debounce(function () { self.renderFa(); }, 160);
    this.detectFa = debounce(function () { self.autoFa(); }, 500);
    this.applyInfo();
    this.connect();
  }

  // Keys a touch keyboard does not have (Esc, Tab, Ctrl, arrows…), above it.
  var KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl', null], ['^C', '\x03'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['←', '\x1b[D'], ['→', '\x1b[C'],
    ['|', '|'], ['/', '/'], ['-', '-'], ['~', '~'], ['Aa', 'composer']];
  Tab.prototype.makeKeybar = function () {
    var self = this;
    var bar = h('div', { class: 'keybar' });
    KEYS.forEach(function (k) {
      var b = h('button', { class: 'kb', title: k[1] === 'composer' ? 'Type in a text box (Persian, autocorrect)' : k[0] }, k[0]);
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); });      // keep the keyboard open
      b.addEventListener('click', function () {
        if (k[0] === 'Ctrl') { self.armCtrl(!self.ctrlArmed); return; }
        if (k[1] === 'composer') { self.toggleComposer(); return; }
        if (self.alive) self.send({ t: 'i', d: k[1] });
        self.term.focus();
      });
      if (k[0] === 'Ctrl') self.ctrlBtn = b;
      bar.append(b);
    });
    return bar;
  };
  Tab.prototype.armCtrl = function (on) {
    this.ctrlArmed = on;
    if (this.ctrlBtn) this.ctrlBtn.classList.toggle('on', on);
    if (on) this.term.focus();
  };

  Tab.prototype.focus = function () {
    if (!this.composer.classList.contains('hidden') && document.activeElement === this.ta) return;
    this.term.focus();
  };

  Tab.prototype.ensureOpen = function () {
    if (this.opened) return;
    this.term.open(this.host);
    this.opened = true;
    if (window.WebglAddon) {
      try {
        var gl = new WebglAddon.WebglAddon();
        gl.onContextLoss(function () { gl.dispose(); });
        this.term.loadAddon(gl);
      } catch (e) { /* falls back to the DOM renderer */ }
    }
  };

  Tab.prototype.doFit = function () {
    if (!this.opened || this.pane.classList.contains('hidden-pane')) return;
    try { this.fit.fit(); } catch (e) { /* not visible yet */ }
  };

  Tab.prototype.send = function (msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  };

  Tab.prototype.connect = function () {
    var self = this;
    if (this.closed || this.gone) return;
    // only ONE socket per tab (see ChatTab.connect): otherwise output is written twice
    if (this.ws && !this.ws.swDead && this.ws.readyState <= 1) return;
    if (this.ws) {
      var old = this.ws;
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try { old.close(); } catch (e) { /* already closed */ }
    }
    var ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?id=' + encodeURIComponent(this.id) + '&t=' + encodeURIComponent(token));
    this.ws = ws;
    ws.onopen = function () {
      if (self.ws !== ws) return;
      self.retry = 0;
      self.lastRx = Date.now();
      self.pingAt = 0;
      if (self.opened) self.send({ t: 'r', c: self.term.cols, r: self.term.rows });
      if (self.alive) self.setBanner(null);
    };
    ws.onmessage = function (ev) {
      var msg;
      if (self.ws !== ws) return;
      self.lastRx = Date.now();
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.t === 'o') { self.term.write(msg.d); self.onOutput(); if (self.info.spec.kind === 'run' && !self.foundUrl) self.scanUrl(msg.d); }
      else if (msg.t === 's') {
        self.term.reset();
        if (msg.d) self.term.write(msg.d);
        self.setAlive(msg.alive, msg.code, self.firstSnapshot);
        self.firstSnapshot = false;
        self.onOutput(true);
      } else if (msg.t === 'x') self.setAlive(false, msg.code, false);
      else if (msg.t === 'r') self.setAlive(true, null, false);
      else if (msg.t === 'gone') self.gone = true;
    };
    ws.onclose = function () {
      ws.swDead = true;
      if (self.closed || self.gone || self.ws !== ws) return;
      self.retry++;
      if (self.retry > 2) self.setBanner('reconnecting…', 'fail', true);
      setTimeout(function () { if (self.ws === ws) self.reconnect(); }, Math.min(5000, 300 * self.retry));
    };
  };

  Tab.prototype.reconnect = function () {
    var self = this;
    if (this.closed) return;
    api('GET', 'state').then(function (st) {
      if (!st.sessions.some(function (s) { return s.id === self.id; })) {
        self.gone = true;
        self.alive = false;
        self.applyInfo();
        self.setBanner('session ended (the app was restarted)', 'fail', false, true);
      } else self.connect();
    }).catch(function () { setTimeout(function () { self.reconnect(); }, 2000); });
  };

  Tab.prototype.onOutput = function (snapshot) {
    if (!snapshot && S.active !== this) this.el.classList.add('activity');
    if (this.faOpen) this.scheduleFa();
    else if (S.settings.persianView === 'auto' && !this.faDismissed) this.detectFa();
  };

  Tab.prototype.onBell = function () {
    if (S.active === this && !document.hidden) return;
    var self = this;
    this.el.classList.add('bell');
    toast(this.info.title + ' needs you', 'warn', { onclick: function () { activate(self); } });
    notify('Needs your attention', this.info.title);
  };

  Tab.prototype.setAlive = function (alive, code, initial) {
    var was = this.alive;
    this.alive = !!alive;
    this.exitCode = code;
    this.applyInfo();
    renderProjects();
    if (this.alive) { this.setBanner(null); return; }
    var kind = this.info.spec.kind;
    if (!initial && was && kind === 'shell' && code === 0) { closeTab(this, true); return; }
    var ok = code === 0;
    this.setBanner(ok ? 'finished' : 'exited with code ' + code, ok ? '' : 'fail');
    if (!initial && was && S.active !== this && kind !== 'shell') {
      var self = this;
      toast(this.info.title + (ok ? ' finished' : ' failed (code ' + code + ')'), ok ? 'ok' : 'err', { onclick: function () { activate(self); } });
    }
  };

  // a run command printed the address it serves (Angular, Vite, Django…): offer to open it
  var URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b[^\s"'\x1b]*/;
  Tab.prototype.scanUrl = function (text) {
    var m = URL_RE.exec(String(text || '').replace(/\x1b\[[0-9;]*m/g, ''));
    if (!m) return;
    var port = Number(m[1]);
    this.foundUrl = 'http://localhost:' + port + m[0].replace(/^[^/]*\/\/[^/]*/, '').replace(/[.,;)]+$/, '');
    this.foundPort = port;
    var self = this, server = this.info.spec.where === 'server';
    var p = project(this.info.spec.project);
    if (this.urlBar) this.urlBar.remove();
    this.urlBar = h('div', { class: 'urlbar' }, h('span', { class: 'mono' }, (server ? 'on the server · ' : '') + 'localhost:' + port),
      !server ? h('a', { class: 'btn sm', href: this.foundUrl, target: '_blank', rel: 'noopener' }, 'Open ↗')
        : !S.web && p ? h('button', { class: 'btn sm', onclick: function () { tunnelsDialog(p, { name: self.info.title, remotePort: port, localPort: port < 1024 ? port + 10000 : port, http: true }); } }, 'Forward to this computer…')
          : h('span', { class: 'muted', title: 'Port forwarding is in the installed app' }, 'port forwarding: installed app'),
      h('button', { class: 'icon-btn', title: 'Hide', onclick: function () { self.urlBar.remove(); } }, '✕'));
    this.body.append(this.urlBar);
    renderProjects();
  };

  Tab.prototype.setBanner = function (text, cls, noButtons, onlyClose) {
    if (this.banner) { this.banner.remove(); this.banner = null; }
    if (!text) return;
    var self = this;
    this.banner = h('div', { class: 'banner ' + (cls || '') }, text,
      noButtons || onlyClose ? null : h('button', { class: 'btn sm', title: 'Enter', onclick: function () { self.restart(); } }, 'Restart'),
      noButtons ? null : h('button', { class: 'btn sm', onclick: function () { closeTab(self, true); } }, 'Close'));
    this.body.append(this.banner);
  };

  Tab.prototype.applyInfo = function () {
    var i = this.info;
    this.ttlEl.textContent = i.title;
    this.el.title = i.title + (i.spec.project ? ' — ' + i.spec.project : '') + ' (' + i.spec.where + ')';
    this.el.classList.toggle('exited', !this.alive);
    this.el.classList.toggle('fail', !this.alive && this.exitCode !== 0 && this.exitCode !== null && this.exitCode !== undefined);
    this.el.classList.toggle('busy', this.alive && i.spec.kind === 'run');
  };

  Tab.prototype.restart = function () {
    var self = this;
    if (this.gone) return;
    this.setBanner(null);
    api('POST', 'sessions/' + this.id + '/restart').then(function (info) {
      self.info = info;
      self.setAlive(true, null, false);
      self.focus();
    }).catch(fail);
  };

  Tab.prototype.stop = function () { api('POST', 'sessions/' + this.id + '/stop').catch(fail); };

  Tab.prototype.keyFilter = function (e) {
    if (e.type !== 'keydown') return true;
    if (isGlobalShortcut(e)) return false;
    var ck = e.ctrlKey && !e.altKey && !e.metaKey;
    // Ctrl+C copies when text is selected (otherwise it stays ^C for the shell); Ctrl+Shift+C always copies
    if (ck && e.code === 'KeyC' && (e.shiftKey || this.term.hasSelection())) {
      e.preventDefault();
      var t = this.term.getSelection();
      if (t && navigator.clipboard) navigator.clipboard.writeText(t).catch(fail);
      if (!e.shiftKey) this.term.clearSelection();
      return false;
    }
    if (ck && e.code === 'KeyV') return false;    // Ctrl+V / Ctrl+Shift+V: the browser pastes
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyF') { e.preventDefault(); this.openSearch(); return false; }
    return true;
  };

  Tab.prototype.paste = function () {
    var self = this;
    if (!navigator.clipboard || !navigator.clipboard.readText) { toast('Use Ctrl+V to paste', 'warn'); return; }
    navigator.clipboard.readText().then(function (t) { if (t) self.term.paste(t); self.term.focus(); })
      .catch(function () { toast('Clipboard access denied — use Ctrl+V', 'warn'); });
  };

  Tab.prototype.openSearch = function () {
    var self = this;
    if (this.searchEl) { this.searchEl.querySelector('input').focus(); return; }
    var inp = h('input', { placeholder: 'Find', dir: 'auto', 'data-voice-to-text': 'off' });
    function go(prev) {
      if (!inp.value) return;
      var found = prev ? self.search.findPrevious(inp.value) : self.search.findNext(inp.value);
      inp.style.color = found ? '' : 'var(--err)';
    }
    function close() { if (self.searchEl) { self.searchEl.remove(); self.searchEl = null; } self.term.clearSelection(); self.term.focus(); }
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey); }
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    inp.addEventListener('input', debounce(function () { go(false); }, 150));
    this.searchEl = h('div', { class: 'searchbar' }, inp,
      h('button', { class: 'icon-btn', title: 'Previous (Shift+Enter)', onclick: function () { go(true); } }, '↑'),
      h('button', { class: 'icon-btn', title: 'Next (Enter)', onclick: function () { go(false); } }, '↓'),
      h('button', { class: 'icon-btn', title: 'Close', onclick: close }, '✕'));
    this.host.append(this.searchEl);
    inp.focus();
  };

  // Persian reading view: terminals cannot shape/order Persian; the browser can.
  Tab.prototype.toggleFa = function (force) {
    this.faOpen = typeof force === 'boolean' ? force : !this.faOpen;
    this.fa.classList.toggle('hidden', !this.faOpen);
    if (this.faOpen) { this.renderFa(); this.faLines.scrollTop = this.faLines.scrollHeight; }
    var self = this;
    requestAnimationFrame(function () { self.doFit(); });
  };

  Tab.prototype.autoFa = function () {
    if (this.faOpen || this.faDismissed || S.settings.persianView !== 'auto') return;
    var b = this.term.buffer.active;
    for (var i = Math.max(0, b.length - this.term.rows - 20); i < b.length; i++) {
      var l = b.getLine(i);
      if (l && FA_RE.test(l.translateToString(true))) { this.toggleFa(true); return; }
    }
  };

  var EDGE_START = /^\s*[─-╿]\s?/;
  var EDGE_END = /\s?[─-╿]\s*$/;
  var ONLY_BOX = /^[\s─-▟]*$/;

  Tab.prototype.renderFa = function () {
    if (!this.faOpen) return;
    var b = this.term.buffer.active;
    var lines = [];
    for (var i = Math.max(0, b.length - 800); i < b.length; i++) {
      var l = b.getLine(i);
      if (!l) continue;
      var s = l.translateToString(true);
      if (l.isWrapped && lines.length) lines[lines.length - 1] += s; else lines.push(s);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    var box = this.faLines;
    var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    var frag = document.createDocumentFragment();
    var lastGap = true;
    lines.forEach(function (raw) {
      var t = raw.replace(EDGE_START, '').replace(EDGE_END, '');
      if (!t.trim() || ONLY_BOX.test(t)) {
        if (/[─-╿]{3,}/.test(raw)) { frag.append(h('div', { class: 'fa-sep' })); lastGap = true; }
        else if (!lastGap) { frag.append(h('div', { class: 'fa-gap' })); lastGap = true; }
        return;
      }
      lastGap = false;
      var fa = FA_RE.test(t);
      frag.append(h('div', { class: 'fa-line' + (fa ? '' : ' code'), dir: 'auto' }, fa ? t.trim() : t.replace(/\s+$/, '')));
    });
    box.replaceChildren(frag);
    if (atBottom) box.scrollTop = box.scrollHeight;
  };

  Tab.prototype.toggleComposer = function (force) {
    var show = typeof force === 'boolean' ? force : this.composer.classList.contains('hidden');
    this.composer.classList.toggle('hidden', !show);
    var self = this;
    requestAnimationFrame(function () { self.doFit(); if (show) self.ta.focus(); else self.term.focus(); });
  };

  Tab.prototype.composerKey = function (e) {
    if (e.isComposing || isGlobalShortcut(e)) return;
    var ta = this.ta;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      var text = ta.value;
      if (!text.trim() || !this.alive) return;
      this.history.push(text);
      this.histPos = -1;
      this.term.paste(text);
      var self = this;
      setTimeout(function () { self.send({ t: 'i', d: '\r' }); }, 80);
      ta.value = '';
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); this.term.focus(); return; }
    if (e.key === 'ArrowUp' && this.history.length && !ta.value) {
      e.preventDefault();
      this.histPos = this.histPos < 0 ? this.history.length - 1 : Math.max(0, this.histPos - 1);
      ta.value = this.history[this.histPos];
    }
  };

  Tab.prototype.dispose = function () {
    this.closed = true;
    if (this.ws) try { this.ws.close(); } catch (e) { /* ignore */ }
    try { this.term.dispose(); } catch (e) { /* ignore */ }
    this.el.remove();
    this.pane.remove();
  };

  // ------------------------------------------------------------------ layout: split sections
  var L = { root: null, groups: [], focused: null, zoom: null };
  var gidSeq = 0;

  function Group() {
    var g = this;
    this.id = 'g' + (++gidSeq);
    this.tabs = [];
    this.active = null;
    this.tabsEl = h('div', { class: 'gtabs' });
    this.closeBtn = h('button', { class: 'icon-btn', title: 'Close section (tabs move to the next one)', onclick: function () { closeGroup(g); } }, '✕');
    this.bar = h('div', { class: 'gbar' }, h('button', { class: 'icon-btn menu-btn', title: 'Projects', onclick: function () { openDrawer(); } }, '☰'), this.tabsEl,
      h('button', { class: 'icon-btn newtab', title: 'New tab (Alt+T)', onclick: function (e) { focusGroup(g); newTabMenu(e.currentTarget); } }, '+'),
      h('span', { class: 'grow' }),
      h('span', { class: 'gtools' },
        h('button', { class: 'icon-btn', title: 'Split right (Alt+\\)', onclick: function () { splitGroup(g, 'right'); } }, '◫'),
        h('button', { class: 'icon-btn', title: 'Split down (Alt+-)', onclick: function () { splitGroup(g, 'bottom'); } }, '⊟'),
        this.closeBtn));
    this.bar.addEventListener('dblclick', function (e) { if (e.target === g.bar || e.target === g.tabsEl) toggleZoom(g); });
    this.tabsEl.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // native horizontal scroll: let it through
      e.preventDefault();
      g.tabsEl.scrollLeft += e.deltaY;
    }, { passive: false });
    // the whole tab bar is one drop target: a gap opens where the tab will land and the other tabs slide
    this.bar.addEventListener('dragover', function (e) {
      if (!(dragTab || foreignDrag(e))) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      placeGap(g, stripIndex(g, e.clientX));
    });
    this.bar.addEventListener('drop', function (e) {
      if (!(dragTab || foreignDrag(e))) return;
      e.preventDefault(); e.stopPropagation();
      var i = gap.g === g ? gap.i : stripIndex(g, e.clientX);
      clearGap(true);
      if (foreignDrag(e)) { takeDropped(e, g, null, i); return; }
      var t = dragTab; endTabDrag(t);
      moveTab(t, g, i);
    });
    this.emptyEl = h('div', { class: 'gempty' }, 'Drop a tab here, or press +');
    this.panesEl = h('div', { class: 'gpanes' }, this.emptyEl);
    this.dropEl = h('div', { class: 'drop-ind hidden' });
    this.el = h('div', { class: 'group' }, this.bar, this.panesEl, this.dropEl);
    this.el.addEventListener('mousedown', function () { if (L.focused !== g) focusGroup(g, true); }, true);
    this.el.addEventListener('dragover', function (e) {
      if (!(dragTab || foreignDrag(e)) || g.bar.contains(e.target)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      if (gap.g) clearGap();
      g.showDrop(dropZone(g, e));
    });
    this.el.addEventListener('dragleave', function (e) { if (!g.el.contains(e.relatedTarget)) g.showDrop(null); });
    this.el.addEventListener('drop', function (e) {
      if (foreignDrag(e) && !g.bar.contains(e.target)) { e.preventDefault(); var fz = dropZone(g, e); g.showDrop(null); takeDropped(e, g, fz); return; }
      if (!dragTab || g.bar.contains(e.target)) return;
      e.preventDefault();
      var z = dropZone(g, e);
      g.showDrop(null);
      var t = dragTab; endTabDrag(t);
      if (z === 'center') moveTab(t, g, g.tabs.length);
      else {
        if (t.group === g && g.tabs.length === 1) return;
        var ng = splitGroup(g, z, true);
        moveTab(t, ng, 0);
      }
    });
    new ResizeObserver(debounce(function () { if (g.active) g.active.doFit(); }, 50)).observe(this.panesEl);
    this.node = { type: 'g', g: this };
  }

  Group.prototype.showDrop = function (zone) {
    var d = this.dropEl;
    if (!zone) { d.classList.add('hidden'); return; }
    var top = this.bar.offsetHeight;
    var half = 'calc((100% - ' + top + 'px) / 2)';
    var box = { center: [top + 'px', '0', '0', '0'], left: [top + 'px', '50%', '0', '0'], right: [top + 'px', '0', '0', '50%'],
      top: [top + 'px', '0', half, '0'], bottom: ['calc(' + top + 'px + ' + half + ')', '0', '0', '0'] }[zone];
    d.style.top = box[0]; d.style.right = box[1]; d.style.bottom = box[2]; d.style.left = box[3];
    d.classList.remove('hidden');
  };

  Group.prototype.renderEmpty = function () {
    this.emptyEl.classList.toggle('hidden', !!this.tabs.length || L.groups.length < 2);
  };

  function dropZone(g, e) {
    var r = g.panesEl.getBoundingClientRect();
    var x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    var edge = Math.min(x, 1 - x, y, 1 - y);
    if (edge > 0.22) return 'center';
    if (edge === x) return 'left';
    if (edge === 1 - x) return 'right';
    return edge === y ? 'top' : 'bottom';
  }

  function locate(target, node, parent, idx) {
    node = node || L.root;
    if (node === target) return { parent: parent || null, i: idx || 0 };
    if (node.type === 's') {
      for (var i = 0; i < node.kids.length; i++) {
        var r = locate(target, node.kids[i], node, i);
        if (r) return r;
      }
    }
    return null;
  }

  function splitGroup(g, side, noRender) {
    if (compact()) return g;                  // one section at a time on narrow screens
    if (S.active && S.active.info.spec.project) L.lastProject = S.active.info.spec.project;
    var dir = side === 'left' || side === 'right' ? 'h' : 'v';
    var before = side === 'left' || side === 'top';
    var ng = new Group();
    L.groups.push(ng);
    var loc = locate(g.node);
    if (loc && loc.parent && loc.parent.dir === dir) {
      var half = loc.parent.sizes[loc.i] / 2;
      loc.parent.sizes[loc.i] = half;
      var at = before ? loc.i : loc.i + 1;
      loc.parent.kids.splice(at, 0, ng.node);
      loc.parent.sizes.splice(at, 0, half);
    } else {
      var sp = { type: 's', dir: dir, kids: before ? [ng.node, g.node] : [g.node, ng.node], sizes: [1, 1] };
      if (loc && loc.parent) loc.parent.kids[loc.i] = sp; else L.root = sp;
    }
    L.zoom = null;
    focusGroup(ng);
    if (!noRender) renderLayout();
    return ng;
  }

  function removeGroup(g) {
    if (L.groups.length < 2) return;
    var loc = locate(g.node);
    if (!loc || !loc.parent) return;
    var par = loc.parent;
    par.kids.splice(loc.i, 1);
    par.sizes.splice(loc.i, 1);
    if (par.kids.length === 1) {
      var only = par.kids[0];
      var pl = locate(par);
      if (pl && pl.parent) pl.parent.kids[pl.i] = only; else L.root = only;
    }
    L.groups.splice(L.groups.indexOf(g), 1);
    if (L.zoom === g) L.zoom = null;
    g.el.remove();
    if (L.focused === g) focusGroup(L.groups[0]);
    renderLayout();
  }

  function closeGroup(g) {
    if (L.groups.length < 2) return;
    var other = L.groups.find(function (x) { return x !== g; });
    g.tabs.slice().forEach(function (t) { moveTab(t, other, other.tabs.length, true); });
    removeGroup(g);
  }

  function toggleZoom(g) {
    if (L.groups.length < 2 && !L.zoom) return;
    L.zoom = L.zoom === g ? null : g;
    renderLayout();
  }

  function focusGroup(g, keepTab) {
    if (!g) return;
    L.focused = g;
    L.groups.forEach(function (x) { x.el.classList.toggle('focused', x === g && L.groups.length > 1); });
    S.active = g.active;
    if (!keepTab && g.active) activate(g.active);
    renderTitle();
  }

  // flex-grow as a share of 1000: a sum below 1 would leave part of the area empty
  function grow(node, i) {
    var sum = node.sizes.reduce(function (x, y) { return x + y; }, 0) || 1;
    return Math.max(1, Math.round(node.sizes[i] / sum * 1000));
  }

  // a drag that never ended (its classes block text selection everywhere): the next press clears them
  // (a new press means every earlier drag is over: one mouse has one button down)
  var drags = [];
  document.addEventListener('pointerdown', function () {
    drags.slice().forEach(function (end) { end(); });
    document.body.classList.remove('resizing-h', 'resizing-v', 'star-drag');
  }, true);

  // drag with mouse, finger or pen: start(e) returns {move(e), up()}; the page does not scroll meanwhile
  function onDrag(el, start) {
    el.addEventListener('pointerdown', function (e) {
      if (e.button) return;                     // only the main mouse button
      e.preventDefault();
      var d = start(e);
      if (!d) return;
      // the mouse let go outside the window (Linux / Wayland send no pointerup then): end it anyway —
      // else the page keeps body.resizing-* and no text can be selected any more
      try { if (el.setPointerCapture) el.setPointerCapture(e.pointerId); } catch (x) { /* old browsers */ }
      var ended = false;
      drags.push(end);
      function move(ev) {
        if (ev.pointerId !== e.pointerId) return;
        if (ev.pointerType === 'mouse' && ev.buttons === 0) { end(); return; }
        d.move(ev);
      }
      function up(ev) { if (!ev || ev.pointerId === undefined || ev.pointerId === e.pointerId) end(); }
      function end() {
        if (ended) return;
        ended = true;
        drags = drags.filter(function (f) { return f !== end; });
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        window.removeEventListener('blur', end);
        d.up();
      }
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      window.addEventListener('blur', end);
    });
  }

  function gutter(node, i, splitEl) {
    var gEl = h('div', { class: 'gutter ' + node.dir });
    onDrag(gEl, function (e) {
      var cells = Array.prototype.filter.call(splitEl.children, function (c) { return c.classList.contains('cell'); });
      var a = cells[i], b = cells[i + 1];
      var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      var horiz = node.dir === 'h';
      var total = horiz ? ra.width + rb.width : ra.height + rb.height;
      var sum = node.sizes[i] + node.sizes[i + 1];
      var start = horiz ? e.clientX : e.clientY;
      var startA = horiz ? ra.width : ra.height;
      gEl.classList.add('drag');
      document.body.classList.add(horiz ? 'resizing-h' : 'resizing-v');
      function move(ev) {
        var pos = horiz ? ev.clientX : ev.clientY;
        var wa = Math.max(total * 0.08, Math.min(total * 0.92, startA + pos - start));
        node.sizes[i] = sum * wa / total;
        node.sizes[i + 1] = sum - node.sizes[i];
        a.style.flex = grow(node, i) + ' 1 0px';
        b.style.flex = grow(node, i + 1) + ' 1 0px';
      }
      function up() {
        gEl.classList.remove('drag');
        document.body.classList.remove('resizing-h', 'resizing-v');
        fitAll();
        saveLayout();
      }
      return { move: move, up: up };
    });
    gEl.addEventListener('dblclick', function () {
      var sum = node.sizes[i] + node.sizes[i + 1];
      node.sizes[i] = node.sizes[i + 1] = sum / 2;
      renderLayout();
    });
    return gEl;
  }

  function renderLayout() {
    function build(n) {
      if (n.type === 'g') return n.g.el;
      var el = h('div', { class: 'split ' + n.dir });
      n.kids.forEach(function (k, i) {
        if (i) el.append(gutter(n, i - 1, el));
        el.append(h('div', { class: 'cell', style: 'flex:' + grow(n, i) + ' 1 0px' }, build(k)));
      });
      return el;
    }
    $('#layout').replaceChildren(L.zoom ? L.zoom.el : build(L.root));
    var many = L.groups.length > 1;
    L.groups.forEach(function (g) {
      g.closeBtn.classList.toggle('hidden', !many);
      g.el.classList.toggle('focused', g === L.focused && many);
      g.renderEmpty();
    });
    $('#empty').classList.toggle('hidden', S.tabs.length > 0 || many);
    if (!S.tabs.length && !many) renderEmpty();
    fitAll();
    saveLayout();
  }

  function fitAll() {
    requestAnimationFrame(function () {
      L.groups.forEach(function (g) { if (g.active) { g.active.doFit(); if (g.active.faOpen) g.active.renderFa(); } });
    });
  }

  function moveTab(tab, g, index, noRender) {
    var old = tab.group;
    if (old) {
      old.tabs.splice(old.tabs.indexOf(tab), 1);
      if (old.active === tab) {
        old.active = old.tabs[0] || null;
        if (old.active) showInGroup(old, old.active);
      }
    }
    if (index === undefined || index > g.tabs.length) index = g.tabs.length;
    g.tabs.splice(index, 0, tab);
    tab.group = g;
    var ref = g.tabs[index + 1];
    if (ref && ref.el.parentNode === g.tabsEl) g.tabsEl.insertBefore(tab.el, ref.el); else g.tabsEl.append(tab.el);
    g.panesEl.append(tab.pane);
    arrangeTabs(g);
    syncOrder();
    if (old && old !== g && !old.tabs.length && L.groups.length > 1 && !noRender) removeGroup(old);
    activate(tab);
    if (!noRender) renderLayout();
  }

  function showInGroup(g, tab) {
    g.active = tab;
    g.tabs.forEach(function (t) {
      t.el.classList.toggle('active', t === tab || !!(tab && tab.nestParent === t));   // a chat shown inside its parent: the parent's tab stays lit
      t.pane.classList.toggle('hidden-pane', t !== tab);
    });
  }

  function syncOrder() {
    var order = [];
    walkGroups(function (g) { g.tabs.forEach(function (t) { order.push(t); }); });
    S.tabs = order;
    api('POST', 'order', { ids: order.map(function (t) { return t.id; }) }).catch(function () {});
  }

  function walkGroups(fn, node) {
    node = node || L.root;
    if (!node) return;
    if (node.type === 'g') fn(node.g); else node.kids.forEach(function (k) { walkGroups(fn, k); });
  }

  var saveLayout = debounce(function () {
    function ser(n) {
      if (n.type === 'g') return { type: 'g', tabs: n.g.tabs.map(function (t) { return t.id; }), active: n.g.active ? n.g.active.id : null, focused: n.g === L.focused };
      return { type: 's', dir: n.dir, sizes: n.sizes.slice(), kids: n.kids.map(ser) };
    }
    if (L.root) localStorage.setItem(wkey('sw-layout'), JSON.stringify(ser(L.root)));
  }, 300);

  function initLayout(sessionIds) {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(wkey('sw-layout')) || 'null'); } catch (e) { saved = null; }
    var want = {};
    var focused = null;
    function build(n) {
      if (!n || (n.type !== 'g' && n.type !== 's')) return null;
      if (n.type === 'g') {
        var g = new Group();
        L.groups.push(g);
        (n.tabs || []).forEach(function (id) { if (sessionIds.indexOf(id) >= 0) want[id] = g; });
        g.wantActive = n.active;
        if (n.focused) focused = g;
        return g.node;
      }
      var kids = (n.kids || []).map(build).filter(Boolean);
      if (!kids.length) return null;
      if (kids.length === 1) return kids[0];
      var sizes = (n.sizes || []).slice(0, kids.length);
      while (sizes.length < kids.length) sizes.push(1);
      return { type: 's', dir: n.dir === 'v' ? 'v' : 'h', kids: kids, sizes: sizes };
    }
    L.root = build(saved);
    if (!L.root) { var g0 = new Group(); L.groups.push(g0); L.root = g0.node; }
    L.focused = focused || L.groups[0];
    return want;
  }

  function gridAll() {
    var tabs = S.tabs.slice();
    if (tabs.length < 2) { toast('Open at least two tabs first', 'warn'); return; }
    var cols = Math.ceil(Math.sqrt(tabs.length)), rows = Math.ceil(tabs.length / cols);
    var groups = [];
    L.groups.forEach(function (g) { g.el.remove(); });
    L.groups = [];
    L.zoom = null;
    var rowNodes = [];
    for (var r = 0; r < rows; r++) {
      var kids = [];
      for (var c = 0; c < cols && r * cols + c < tabs.length; c++) {
        var g = new Group();
        L.groups.push(g);
        groups.push(g);
        kids.push(g.node);
      }
      rowNodes.push(kids.length === 1 ? kids[0] : { type: 's', dir: 'h', kids: kids, sizes: kids.map(function () { return 1; }) });
    }
    L.root = rowNodes.length === 1 ? rowNodes[0] : { type: 's', dir: 'v', kids: rowNodes, sizes: rowNodes.map(function () { return 1; }) };
    tabs.forEach(function (t, i) {
      var g = groups[i];
      g.tabs = [t];
      t.group = g;
      g.tabsEl.append(t.el);
      g.panesEl.append(t.pane);
      showInGroup(g, t);
      t.ensureOpen();
    });
    L.focused = groups[0];
    renderLayout();
    activate(tabs[0]);
  }

  function mergeAll() {
    var tabs = S.tabs.slice();
    var g = L.focused || L.groups[0];
    L.groups.forEach(function (x) { if (x !== g) x.el.remove(); });
    L.groups = [g];
    L.root = g.node;
    L.zoom = null;
    g.tabs = [];
    tabs.forEach(function (t) { t.group = g; g.tabs.push(t); g.tabsEl.append(t.el); g.panesEl.append(t.pane); });
    renderLayout();
    if (S.active) activate(S.active); else if (tabs[0]) activate(tabs[0]);
  }

  function layoutItems(tab) {
    if (compact()) return tabStyleItems(tab);
    return tabStyleItems(tab).concat([
      '-',
      { label: 'Split right', k: 'Alt+\\', action: function () { var ng = splitGroup(tab.group, 'right', true); moveTab(tab, ng, 0); } },
      { label: 'Split down', k: 'Alt+-', action: function () { var ng = splitGroup(tab.group, 'bottom', true); moveTab(tab, ng, 0); } },
      L.groups.length > 1 ? { label: 'Move to next section', action: function () {
        var i = L.groups.indexOf(tab.group);
        moveTab(tab, L.groups[(i + 1) % L.groups.length]);
      } } : null,
      '-',
      { label: 'Move to new window', action: function () { moveToNewWindow(tab); } },
      WID ? { label: 'Move to main window', action: function () { moveToWindow(tab, ''); } } : null
    ]).concat((S.windows || []).filter(function (w) { return w.id !== WID; }).map(function (w) {
      return { label: 'Move to window ' + w.n, action: function () { moveToWindow(tab, w.id); } };
    }));
  }

  // ------------------------------------------------------------------ extra windows (second monitor)
  // Every window shows the tabs the server lists for it (win: '' = the main window). Moving a tab
  // only changes that; each window then picks up / lets go of tabs (at once by BroadcastChannel,
  // else on the next poll or when it gets focus).
  var BC = null;
  try { BC = window.BroadcastChannel ? new BroadcastChannel('sw-tabs') : null; } catch (e) { BC = null; }
  if (BC) BC.onmessage = function () { syncTabs(); };
  function tellWindows() { if (BC) try { BC.postMessage({ t: 'sync', from: WID }); } catch (e) { /* closed */ } }
  var leaving = {};            // tab id -> time it left: do not take it back while the move settles

  function newWid() { return Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, '') + 'w'; }

  function windowUrl(wid, take) {
    return location.pathname + '#' + (token ? 't=' + token + '&' : '') + 'w=' + wid + (take ? '&take=' + take : '');
  }

  // at: x/y is the mouse where the tab was let go — the new window opens with its tab right under it
  function moveToNewWindow(tab, x, y, at) {
    var wid = newWid();
    var sc = window.screen || {};
    var aw = sc.availWidth || 1600, ah = sc.availHeight || 1000, al = sc.availLeft || 0, at0 = sc.availTop || 0;
    // a bit smaller than this window, so it reads as a new window and not a jump of this one
    var W = Math.round(Math.max(640, Math.min(aw, (window.outerWidth || 1200) * 0.8)));
    var H = Math.round(Math.max(480, Math.min(ah, (window.outerHeight || 800) * 0.8)));
    if (x === undefined) { x = (window.screenX || 0) + 60; y = (window.screenY || 0) + 60; }
    else if (at) { x -= 70; y -= 50; }
    if (sc.availWidth) {
      x = Math.min(Math.max(x, al), al + aw - W);
      y = Math.min(Math.max(y, at0), at0 + ah - H);
    }
    var w = window.open(windowUrl(wid, tab.id), 'sw-' + wid,
      'popup=yes,width=' + W + ',height=' + H + ',left=' + Math.round(x) + ',top=' + Math.round(y));
    if (!w) { toast('The new window was blocked — allow pop-ups for this app and try again', 'err'); return null; }
    leaving[tab.id] = Date.now();
    removeTab(tab, false);
    return wid;
  }

  function moveToWindow(tab, wid) {
    return api('POST', 'sessions/' + tab.id + '/win', { win: wid }).then(function () {
      leaving[tab.id] = Date.now();
      removeTab(tab, false);
      tellWindows();
    }).catch(fail);
  }

  var syncing = false;
  function syncTabs() {
    if (syncing || !S.booted) return Promise.resolve();
    syncing = true;
    return api('GET', 'tabs' + (document.hidden ? '' : '?vis=1')).then(function (d) {
      syncing = false;
      S.windows = d.windows || [];
      renderTitle();
      var by = {};
      (d.sessions || []).forEach(function (x) { by[x.id] = x; });
      var gone = d.gone || [];
      S.tabs.slice().forEach(function (t) {
        var x = by[t.id];
        if (x && (x.win || '') !== WID) removeTab(t, false);          // moved to another window
        else if (!x && gone.indexOf(t.id) >= 0) removeTab(t, false);  // closed on another device
      });
      var now = Date.now();
      (d.sessions || []).forEach(function (x) {
        if ((x.win || '') !== WID || S.tabs.some(function (t) { return t.id === x.id; })) return;
        if (leaving[x.id] && now - leaving[x.id] < 10000) return;
        if (x.moved && x.moved >= S.bootNow) addTab(x, false);       // moved here (or back from a closed window)
      });
    }).catch(function () { syncing = false; });
  }

  function hasTabDrag(e) {
    var ty = e.dataTransfer && e.dataTransfer.types;
    return !!ty && Array.prototype.indexOf.call(ty, 'application/x-sw-tab') >= 0;
  }
  function foreignDrag(e) { return !dragTab && hasTabDrag(e); }

  // a tab dragged in from another window: it becomes this window's
  function takeDropped(e, g, zone, index) {
    var sid = e.dataTransfer.getData('application/x-sw-tab');
    if (!sid || S.tabs.some(function (t) { return t.id === sid; })) return Promise.resolve(null);
    return api('POST', 'sessions/' + sid + '/win', { win: WID }).then(function (info) {
      var target = zone && zone !== 'center' && !compact() ? splitGroup(g, zone, true) : g;
      var t = addTab(info, false, target);
      if (index !== undefined && index < target.tabs.length - 1) moveTab(t, target, index);
      renderLayout();
      tellWindows();
      return t;
    }).catch(function (er) { fail(er); return null; });
  }

  function outsideWindow(e) {
    if (!e.screenX && !e.screenY) return false;            // some systems report nothing
    var x0 = window.screenX || 0, y0 = window.screenY || 0;
    return e.screenX < x0 || e.screenY < y0 || e.screenX > x0 + (window.outerWidth || 0) || e.screenY > y0 + (window.outerHeight || 0);
  }

  // ------------------------------------------------------------------ tab management
  function activate(tab) {
    if (!tab) return;
    var g = tab.group;
    showInGroup(g, tab);
    if (L.focused !== g) {
      L.focused = g;
      L.groups.forEach(function (x) { x.el.classList.toggle('focused', x === g && L.groups.length > 1); });
    }
    S.active = tab;
    tab.floatUnread = 0;
    syncApprovalDock();
    $('#empty').classList.add('hidden');
    g.renderEmpty();
    tab.el.classList.remove('activity', 'bell', 'done', 'has-warning');
    tab.ensureOpen();
    sessionStorage.setItem('sw-active', tab.id);
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    requestAnimationFrame(function () {
      tab.doFit();
      if (tab.faOpen) tab.renderFa();
      if (!modalStack.length) tab.focus();
    });
    renderTitle();
    saveLayout();
  }

  function windowNumber() {
    var w = WID && (S.windows || []).find(function (x) { return x.id === WID; });
    return w ? w.n : 0;
  }
  function renderTitle() {
    renderFilesBtn();
    var root = $('#projects');
    if (root && root._list) root._list.querySelectorAll('.proj').forEach(function (row) {
      row.classList.toggle('current', !!S.active && S.active.info.spec.project === row.dataset.proj);
    });
    var n = windowNumber();
    document.title = (S.active ? S.active.info.title + ' — ' : '') + 'Simab Workspace' + (n ? ' · window ' + n : '');
  }

  function addTab(info, background, group) {
    var had = S.tabs.find(function (t) { return t.id === info.id; });
    if (had) return had;
    var tab = info.spec.kind === 'chat' ? new window.SWChat.ChatTab(info)
      : info.spec.kind === 'files' ? new window.SWFiles.FilesTab(info)
      : info.spec.kind === 'changes' ? new window.SWFiles.ChangesTab(info)
      : info.spec.kind === 'tasks' && window.SWTasks ? new window.SWTasks.TasksTab(info) : new Tab(info, estimateSize());
    var g = group || L.focused || L.groups[0];
    paintTab(tab);
    tab.group = g;
    g.tabs.push(tab);
    S.tabs.push(tab);
    g.tabsEl.append(tab.el);
    arrangeTabs(g);
    g.panesEl.append(tab.pane);
    nestByRelay(tab);
    if (!background || !g.active) activate(tab);
    else if (g.active !== tab) tab.pane.classList.add('hidden-pane');
    $('#empty').classList.add('hidden');
    g.renderEmpty();
    return tab;
  }

  // A chat started by another chat lives inside its parent: no tab of its own, shown in the parent's place
  // (the parent's chat list opens it, its Minimize goes back). parent null: a normal tab again.
  // a chat another chat started (spec.parentRelay) goes inside its parent on every device — also when
  // the parent's tab comes after its chats (another device, restart)
  function nestByRelay(tab) {
    var sp = tab.info && tab.info.spec || {};
    if (sp.kind !== 'chat') return;
    var isKid = function (t) { return t !== tab && t.isChat && !t.gone && t.info.spec; };
    var par = sp.parentRelay && S.tabs.find(function (t) { return isKid(t) && t.info.spec.relay === sp.parentRelay; });
    if (par) nestTab(tab, par);
    if (sp.relay) S.tabs.forEach(function (t) { if (isKid(t) && t.info.spec.parentRelay === sp.relay && !t.nestParent) nestTab(t, tab); });
  }

  function nestTab(child, parent) {
    if (!child || child === parent || child.nestParent === (parent || undefined)) return;
    if (parent) child.nestParent = parent; else delete child.nestParent;
    child.el.classList.toggle('nested-tab', !!parent);
    if (parent && child.group !== parent.group) {
      var back = parent.group.active;
      moveTab(child, parent.group, undefined, true);
      if (back && back !== child) activate(back);
    }
    if (child.setNest) child.setNest(parent || null);
    if (child.group) showInGroup(child.group, child.group.active);
  }

  // Take a tab out of this window. kill: also end it on the server (else it lives on elsewhere).
  function removeTab(tab, kill) {
      var i = S.tabs.indexOf(tab);
      if (i < 0) return;
      S.tabs.splice(i, 1);
      if (kill && localStorage.removeItem) localStorage.removeItem('sw-tab-style:' + tab.id);
      var g = tab.group;
      var gi = g.tabs.indexOf(tab);
      g.tabs.splice(gi, 1);
      tab.dispose();
      // its chats: closed with it (they keep working on the server; its chat list opens them again);
      // moved to another window: they get their own tabs back here
      S.tabs.filter(function (t) { return t.nestParent === tab; }).forEach(function (t) {
        if (kill) removeTab(t, 'keep'); else nestTab(t, null);
      });
      if (kill && !tab.gone) api('DELETE', 'sessions/' + tab.id + (kill === 'keep' ? '?keep=1' : '')).catch(function () {});
      if (g.active === tab) {
        g.active = null;
        var next = g.tabs[gi] || g.tabs[gi - 1];
        if (next) { if (L.focused === g) activate(next); else showInGroup(g, next); }
      }
      if (!g.tabs.length && L.groups.length > 1) removeGroup(g);
      else {
        if (S.active === tab) S.active = L.focused ? L.focused.active : null;
        if (!S.tabs.length) renderLayout();
        g.renderEmpty();
      }
      renderTitle();
      renderProjects();
      saveLayout();
  }

  function closeTab(tab, force) {
    var go = function () { removeTab(tab, true); };
    if (!force && tab.isChat && tab.busy && !tab.gone && !tab.watching) {
      // Claude is working: closing the tab need not stop it (it may be open on another device too)
      var md = openModal({ title: 'Chat is still working', size: 'sm',
        body: h('div', null, '“' + tab.info.title + '” is still working. Close only this tab and let it finish, or stop it?'),
        foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
          h('button', { class: 'btn danger', onclick: function () { md.close(); tab.interrupt(); setTimeout(go, 400); } }, 'Stop it'),
          h('button', { class: 'btn primary', onclick: function () { md.close(); removeTab(tab, 'keep'); } }, 'Close tab, keep working')] });
      return;
    }
    // uploads/downloads keep going in the background (Mutagen does the copying), so closing is safe
    var safe = ['shell', 'sync-info', 'sync-monitor', 'add-local', 'add-server', 'git-sync-on'];
    var risky = tab.isFiles ? false : tab.isChat ? tab.busy : (tab.alive && !tab.gone && safe.indexOf(tab.info.spec.kind) < 0);
    if (!force && risky && S.settings.confirmClose) {
      confirmDlg('“' + tab.info.title + '” is still running. Close it and stop what it is doing?', 'Close', true)
        .then(function (ok) { if (ok) go(); });
    } else go();
  }

  function openSession(spec, opts) {
    opts = opts || {};
    if (compact()) closeDrawer();
    if (spec.kind === 'chat' && !spec.agent && spec.resume && !spec.watch && !spec.force) {
      var other = runningConv(spec.project, spec.resume);
      var mine = S.tabs.some(function (t) { return t.isChat && !t.gone && !t.info.spec.watch && (t.sessionId === spec.resume || t.info.spec.resume === spec.resume); });
      if (other && other.owner !== 'simab' && !other.tab && !mine) {
        askRunningElsewhere(spec.project, other, (spec.title || '').replace(/^Claude · /, ''));
        return Promise.resolve(null);
      }
    }
    if (spec.kind === 'chat' && spec.resume && !spec.watch) {
      var open = S.tabs.find(function (t) { return t.isChat && !t.gone && (t.sessionId === spec.resume || t.info.spec.resume === spec.resume); });
      if (open) { activate(open); return Promise.resolve(open); }
    }
    if (spec.kind === 'files') {
      var fx = S.tabs.find(function (t) { return t.isFiles && !t.isChanges && !t.gone && (t.info.spec.project || '') === (spec.project || ''); });
      if (fx) { activate(fx); return Promise.resolve(fx); }
    }
    if (spec.kind === 'tasks') {
      var tk = S.tabs.find(function (t) { return t.isTasks && !t.gone; });
      if (tk) { activate(tk); return Promise.resolve(tk); }
    }
    if (spec.kind === 'changes') {
      var cx = S.tabs.find(function (t) { return t.isChanges && !t.gone && t.project === spec.project; });
      if (cx) { if (spec.focus) cx.focusOn = spec.focus; activate(cx); cx.refresh(true); return Promise.resolve(cx); }
    }
    if (spec.kind === 'run') {
      var ex = S.tabs.find(function (t) { return t.info.spec.kind === 'run' && t.info.spec.cmdId === spec.cmdId && t.info.spec.project === spec.project && !t.gone; });
      if (ex) { activate(ex); if (!ex.alive) ex.restart(); return Promise.resolve(ex); }
    }
    if (S.settings.serverPersist && spec.where === 'server') {
      spec.slot = S.tabs.filter(function (t) {
        return t.info.spec.kind === spec.kind && t.info.spec.project === (spec.project || '') && t.info.spec.where === 'server' && !t.gone;
      }).length;
    }
    var sz = estimateSize();
    return api('POST', 'sessions', Object.assign({}, spec, { cols: sz.cols, rows: sz.rows }, WID ? { win: WID } : {})).then(function (info) {
      var t = addTab(info, opts.background);
      if (t && t.isChanges && spec.focus) { t.focusOn = spec.focus; t.refresh(true); }
      renderProjects();
      return t;
    }).catch(function (e) { fail(e); return null; });
  }

  function lastRun(projectName, cmdId) {
    var done = S.tabs.filter(function (t) { return t.info.spec.kind === 'run' && t.info.spec.project === projectName && t.info.spec.cmdId === cmdId && !t.alive && t.exitCode !== undefined; });
    return done[done.length - 1] || null;
  }

  function runningCmd(projectName, cmdId) {
    return S.tabs.find(function (t) { return t.info.spec.kind === 'run' && t.info.spec.project === projectName && t.info.spec.cmdId === cmdId && t.alive && !t.gone; });
  }

  function tabMenu(tab, x, y) {
    if (tab.isChat || tab.isFiles) { tab.menu(x, y, layoutItems(tab)); return; }
    var run = tab.info.spec.kind === 'run';
    showMenu(x, y, [
      { label: 'Copy', k: 'Ctrl+C', disabled: !tab.term.hasSelection(), action: function () { navigator.clipboard.writeText(tab.term.getSelection()).catch(fail); } },
      { label: 'Paste', k: 'Ctrl+V', action: function () { tab.paste(); } },
      { label: 'Find', k: 'Ctrl+Shift+F', action: function () { tab.openSearch(); } },
      { label: 'Clear', action: function () { tab.term.clear(); } },
      '-',
      { label: (tab.faOpen ? 'Hide' : 'Show') + ' Persian reading view', action: function () { tab.toggleFa(); if (!tab.faOpen) tab.faDismissed = true; } },
      { label: 'Persian input box', k: 'Alt+F', action: function () { tab.toggleComposer(); } },
      '-',
      run && tab.info.url ? { label: 'Open ' + tab.info.url.replace(/^https?:\/\//, ''), action: function () { window.open(tab.info.url, '_blank'); } } : null,
      run && tab.alive ? { label: 'Stop', action: function () { tab.stop(); } } : null,
      { label: 'Restart', disabled: tab.gone, action: function () { tab.restart(); } },
      { label: 'Rename…', action: function () { renameTab(tab); } },
      { label: 'Duplicate', disabled: run, action: function () { openSession(Object.assign({}, tab.info.spec, { title: '' })); } }
    ].concat(layoutItems(tab), [
      '-',
      { label: 'Close', k: 'Alt+W', action: function () { closeTab(tab); } },
    ]));
  }

  function renameTab(tab) {
    promptDlg('Rename tab', tab.info.title).then(function (v) {
      if (!v) return;
      api('POST', 'sessions/' + tab.id + '/rename', { title: v }).then(function (info) { tab.info = info; tab.applyInfo(); renderTitle(); }).catch(fail);
    });
  }

  var dragTab = null;
  var gap = { el: null, g: null, i: -1, w: 120 };

  // where in g's strip a tab dropped at clientX lands (the dragged tab itself not counted)
  function stripIndex(g, x) {
    var i = 0;
    g.tabs.forEach(function (t) {
      if (t === dragTab) return;
      var r = t.el.getBoundingClientRect();
      if (x > r.left + r.width / 2) i++;
    });
    return i;
  }

  // FLIP: the tabs of the strip slide from where they were to where they are now
  function slideTabs(els, before) {
    els.forEach(function (el, k) {
      var dx = before[k] - el.getBoundingClientRect().left;
      if (!dx || !el.style) return;
      el.style.transition = 'none';
      el.style.transform = 'translateX(' + dx + 'px)';
    });
    requestAnimationFrame(function () {
      els.forEach(function (el) { if (!el.style) return; el.style.transition = 'transform .15s ease-out'; el.style.transform = ''; });
    });
  }

  function placeGap(g, i) {
    if (gap.g === g && gap.i === i) return;
    var groups = gap.g && gap.g !== g ? [gap.g, g] : [g];
    var els = [];
    groups.forEach(function (x) { x.tabs.forEach(function (t) { if (t !== dragTab) els.push(t.el); }); });
    var before = els.map(function (el) { return el.getBoundingClientRect().left; });
    if (!gap.el) {
      gap.el = h('div', { class: 'tab-gap' });
    }
    gap.el.style.width = gap.w + 'px';
    var rest = g.tabs.filter(function (t) { return t !== dragTab; });
    var ref = rest[i];
    if (ref && ref.el.parentNode === g.tabsEl) g.tabsEl.insertBefore(gap.el, ref.el); else g.tabsEl.append(gap.el);
    gap.g = g; gap.i = i;
    slideTabs(els, before);
  }

  function clearGap(quiet) {
    if (!gap.el || !gap.g) { gap.g = null; gap.i = -1; return; }
    var g = gap.g;
    var els = g.tabs.filter(function (t) { return t !== dragTab; }).map(function (t) { return t.el; });
    var before = els.map(function (el) { return el.getBoundingClientRect().left; });
    gap.el.remove();
    gap.g = null; gap.i = -1;
    if (!quiet) slideTabs(els, before);
  }

  function endTabDrag(tab) {
    clearGap(true);
    if (tab) tab.el.classList.remove('dragging', 'drag-src');
    document.body.classList.remove('dragging-tab');
    L.groups.forEach(function (g) { g.showDrop(null); });
  }

  function setupDrag(tab) {
    var el = tab.el;
    el.addEventListener('dragstart', function (e) {
      dragTab = tab; el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', tab.id);
      e.dataTransfer.setData('application/x-sw-tab', tab.id);
      document.body.classList.add('dragging-tab');
      var r = el.getBoundingClientRect();
      gap.w = Math.round(r.width) || 120;
      if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(el, Math.max(0, e.clientX - r.left) || 20, Math.max(0, e.clientY - r.top) || 12);
      // the tab leaves its place for a gap of the same width (after the browser has taken its picture)
      setTimeout(function () {
        if (dragTab !== tab || !tab.group) return;
        el.classList.add('drag-src');
        placeGap(tab.group, tab.group.tabs.indexOf(tab));
      }, 0);
    });
    el.addEventListener('dragend', function (e) {
      // dropped outside every window (on the desktop, the other monitor…): a new window, like VS Code
      var dt = e && e.dataTransfer;
      endTabDrag(tab);
      if (dt && dt.dropEffect === 'none' && outsideWindow(e) && !compact() && S.tabs.indexOf(tab) >= 0) {
        moveToNewWindow(tab, e.screenX, e.screenY, true);
      } else if (dt && dt.dropEffect === 'move') setTimeout(syncTabs, 400);      // maybe taken by another window
      dragTab = null;
    });
  }

  // the drag left the window: close the gap, the tab will go to a new window
  document.addEventListener('dragleave', function (e) { if (!e.relatedTarget && gap.g) clearGap(); });
  document.addEventListener('drop', function () { if (!dragTab) setTimeout(function () { clearGap(true); }, 0); });

  // ------------------------------------------------------------------ project actions
  function sessionTitle(c) { return (c.title || c.first || c.last || c.id).replace(/\s+/g, ' ').slice(0, 70); }

  function claudeDefault() { return !S.settings.chatProvider || S.settings.chatProvider === 'claude'; }
  function chatName() { return claudeDefault() ? 'Claude' : 'Codex'; }

  function resumeLatest(name) {
    if (!claudeDefault()) {
      api('GET', 'activity?all=1&limit=2000').then(function (d) {
        var agent = S.web ? 'codex-server' : S.settings.chatProvider;
        var last = (d.items || []).find(function (x) { return x.agent === agent && x.session && x.project === name && (agent !== 'codex' || isHere(x)); });
        if (last) historyActions(last)[0].fn();
        else openSession({ kind: 'chat', project: name });
      }).catch(fail);
      return;
    }
    api('GET', 'claude-sessions/' + encodeURIComponent(name || '')).then(function (d) {
      var c = d.sessions[0];
      if (!c) { openSession({ kind: 'chat', project: name }); return; }
      openSession({ kind: 'chat', project: name, resume: c.id, title: 'Claude · ' + sessionTitle(c) });
    }).catch(fail);
  }

  function pickClaudeSession(name, cb) {
    var list = h('div', { class: 'sess-list' }, h('div', { class: 'muted' }, 'Loading…'));
    var filter = h('input', { class: 'inp', placeholder: 'Filter conversations', dir: 'auto', autofocus: true });
    var all = [];
    function render() {
      var q = filter.value.trim().toLowerCase();
      var shown = all.filter(function (c) { return !q || (c.title + ' ' + c.first + ' ' + c.last).toLowerCase().indexOf(q) >= 0; });
      if (!shown.length) { list.replaceChildren(h('div', { class: 'muted' }, all.length ? 'No match' : 'No conversations yet')); return; }
      list.replaceChildren.apply(list, shown.map(function (c) {
        return h('div', { class: 'sess' },
          h('button', { class: 'sess-main', onclick: function () { md.close(); cb(c.id, sessionTitle(c)); } },
            h('div', { class: 'st', dir: 'auto' }, sessionTitle(c)),
            h('div', { class: 'sm' }, window.SWChat.fmtTime(c.mtime) + ' · ' + plural(c.prompts, 'message'))),
          null);
      }));
    }
    filter.addEventListener('input', render);
    var md = openModal({ title: 'Conversations' + (name ? ' — ' + name : ''), body: [filter, h('div', { style: 'height:8px' }), list] });
    api('GET', 'claude-sessions/' + encodeURIComponent(name || '')).then(function (d) { all = d.sessions; render(); })
      .catch(function (e) { list.replaceChildren(h('div', { class: 'muted' }, e.message)); });
  }

  // ------------------------------------------------------------------ Claude sessions running on the server
  // From this app, VS Code or a terminal (the server's ~/.claude/sessions). Shown on the project,
  // listed in "Claude sessions", and checked before a conversation is opened a second time.
  var OWNER = { simab: 'this app', vscode: 'VS Code', terminal: 'terminal', other: 'another program' };
  function ownerLabel(x) { return x.tab ? 'here, in a tab' : (OWNER[x.owner] || x.owner) + (x.tmux ? ' (tmux)' : ''); }
  function runningOf(name) { return (S.running && S.running[name]) || []; }
  function openChats(name) {
    var rows = runningOf(name).slice();
    S.tabs.forEach(function (tab) {
      var sp = tab.info.spec;
      if (!tab.isChat || tab.gone || tab.closed || sp.watch || (sp.project || '') !== name ||
          (sp.agent && !/^codex(-server)?$/.test(sp.agent) && sp.agent !== 'claude')) return;
      var sid = tab.sessionId || sp.resume;
      if (rows.some(function (x) { return x.tab === tab.id || (sid && x.sessionId === sid && (x.agent || 'claude') === (sp.agent || 'claude')); })) return;
      rows.push({ tab: tab.id, sessionId: sid || tab.id, agent: sp.agent || 'claude', localTab: true,
        name: tab.info.title, status: tab.busy ? 'busy' : tab.alive === false ? 'offline' : 'idle' });
    });
    return rows;
  }
  function openChatProjects() {
    return Array.from(new Set(Object.keys(S.running || {}).concat(S.tabs.filter(function (t) { return t.isChat && !t.gone; })
      .map(function (t) { return t.info.spec.project || ''; }))));
  }
  function runningConv(name, conv) { return runningOf(name).find(function (x) { return x.sessionId === conv; }) || null; }

  function refreshRunning(force) {
    if (!serverReady()) return Promise.resolve();
    return api('GET', 'claude-running' + (force ? '?force=1' : '')).then(function (d) {
      var key = JSON.stringify(Object.keys(d.projects).sort().map(function (k) {
        return [k, d.projects[k].map(function (x) { return [x.pid, x.status, x.tab]; })];
      }));
      S.running = d.projects;
      if (key !== S.runningKey) { S.runningKey = key; renderProjects(); }
      window.dispatchEvent(new CustomEvent('sw-running'));
    }).catch(function () {});
  }

  function runningBadge(p) {
    var list = openChats(p.name);
    if (!list.length) return null;
    var busy = list.some(function (x) { return x.status === 'busy'; });
    return h('span', { class: 'gb run' + (busy ? ' busy' : ''), title: plural(list.length, 'open chat') + ' · ' +
      list.map(function (x) { return ownerLabel(x) + ' · ' + (x.status || '?'); }).join(', ') + ' — click to see them',
      onclick: function (e) { e.stopPropagation(); claudeSessionsDialog(p); } }, actionIcon(providerIcon(list[0].agent || 'claude')), String(list.length));
  }

  function claudeStop(project, x) {
    return api('POST', 'claude-running/stop', { project: project, pid: x.pid, sessionId: x.sessionId }).then(function (d) {
      S.running = S.running || {};
      S.running[project] = d.running;
      renderProjects();
      window.dispatchEvent(new CustomEvent('sw-running'));
      return d;
    });
  }

  // continue a conversation here that another Claude is running: stop that one first
  function claudeTakeOver(project, x, title) {
    return claudeStop(project, x).then(function () {
      return openSession({ kind: 'chat', project: project, resume: x.sessionId, title: title || '' });
    }).catch(fail);
  }

  function claudeWatch(project, conv, title) {
    var open = S.tabs.find(function (t) { return t.isChat && !t.gone && t.info.spec.watch && t.info.spec.resume === conv; });
    if (open) { activate(open); return Promise.resolve(open); }
    return openSession({ kind: 'chat', project: project, resume: conv, watch: true, title: 'Watch · ' + (title || project).slice(0, 60) });
  }

  // a conversation another program is running: ask instead of starting a second Claude on it
  function askRunningElsewhere(project, x, title) {
    var where = ownerLabel(x);
    var md = openModal({ title: 'Already running in ' + where, size: 'sm',
      body: h('div', null, '“' + (title || 'This conversation') + '” is running in ' + where + (x.status ? ' (' + x.status + ')' : '') +
        '. Opening it here as well would start a second Claude on the same conversation.'),
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
        h('button', { class: 'btn', onclick: function () { md.close(); claudeWatch(project, x.sessionId, title); } }, 'Watch it'),
        h('button', { class: 'btn primary', onclick: function () { md.close(); claudeTakeOver(project, x, title ? 'Claude · ' + title : ''); } }, 'Stop it there, continue here')] });
  }

  // Claude sessions of one project (p), or of every project (p = null): what runs now — here,
  // in VS Code or a terminal — and the earlier conversations.
  function watchSession(x) {
    var view = h('div', { class: 'sess-list' }, 'Waiting for messages…'), closed = false, timer;
    openModal({ title: 'Live · ' + x.owner + ' · ' + x.name, body: view,
      onclose: function () { closed = true; clearTimeout(timer); } });
    function poll() {
      var req = x.device ? api('GET', 'chat-presence?watch=' + encodeURIComponent(x.sessionId))
        : api('POST', 'codex-sessions', { project: x.project, agent: x.agent, watch: x.sessionId });
      req.then(function (d) {
        var row = (d.sessions || []).find(function (r) { return (r.sessionId || r.id) === x.sessionId && r.device === x.device; });
        if (!row) { view.textContent = 'Session unavailable'; return; }
        var end = view.scrollHeight - view.clientHeight - view.scrollTop < 50;
        var lines = (row.recent || []).map(function (pair) {
          return h('div', { class: 'sess', style: 'display:block;padding:10px;white-space:pre-wrap;overflow-wrap:anywhere' },
            h('b', { class: 'muted' }, pair[0] === 'user' ? 'You' : 'Assistant'), h('div', { dir: 'auto' }, pair[1]));
        });
        view.replaceChildren.apply(view, [h('div', { class: 'muted' }, (row.status || 'Read only') +
          (lines.length ? '' : ' · Waiting for messages…'))].concat(lines));
        if (end) view.scrollTop = view.scrollHeight;
      }).catch(function (e) { view.textContent = e.message; }).finally(function () {
        if (!closed) timer = setTimeout(poll, 4000);
      });
    }
    poll();
  }

  function claudeSessionsDialog(p) {
    var all = !p, past = null, timer = null, external = [], peers = [], searchTimer, generation = 0;
    var warning = h('div', { class: 'muted' });
    var runBox = h('div', { class: 'run-list' }, h('div', { class: 'muted' }, 'Looking on the server…'));
    var pastBox = h('div', { class: 'sess-list' }, h('div', { class: 'muted' }, 'Loading…'));
    var filter = h('input', { class: 'inp', placeholder: 'Filter conversations', dir: 'auto' });
    var NOPROJ = 'No project (home folder)';
    function pname(name) { return name ? pTitle(S.projects.find(function (x) { return x.name === name; })) || name : NOPROJ; }
    function titleOf(conv) {
      var c = (past || []).find(function (x) { return x.id === conv; });
      return c ? sessionTitle(c) : '';
    }
    function act(label, cls, fn, title) { return h('button', { class: 'btn sm' + (cls ? ' ' + cls : ''), title: title || null, onclick: fn }, label); }
    function row(proj, x, depth, kids) {
      var t = (x.localTab ? x.name : titleOf(x.sessionId)) || x.name || x.sessionId.slice(0, 8);
      var saved = /^codex/.test(x.agent) && codexPast.find(function (c) {
        return c.id === x.sessionId && c.agent === x.agent;
      });
      if (saved && (!x.name || x.name === 'Codex' || (saved.first || '').indexOf(x.name) === 0)) t = saved.title;
      var tab = x.tab && S.tabs.find(function (y) { return y.id === x.tab; });
      var acts = [];
      if (x.readOnly) acts.push(act('Watch', 'primary', function () { watchSession(x); }));
      else if (tab) acts.push(act('Show', 'primary', function () { md.close(); activate(tab); }));
      else if (x.owner === 'simab') acts.push(act('Open', 'primary', function () { md.close(); openSession({ kind: 'chat', project: proj, resume: x.sessionId, title: 'Claude · ' + t }); }, 'Open its chat here (the same Claude)'));
      else {
        acts.push(act('Watch', '', function () { md.close(); claudeWatch(proj, x.sessionId, t); }, 'See it live here, read-only'));
        acts.push(act('Continue here', 'primary', function () {
          confirmDlg('Stop it in ' + ownerLabel(x) + ' and continue “' + t + '” here?', 'Continue here').then(function (ok) {
            if (ok) { md.close(); claudeTakeOver(proj, x, 'Claude · ' + t); }
          });
        }, 'Stops it there, then opens the conversation here'));
      }
      if (x.localTab && tab) acts.push(act('Close', '', function () { md.close(); closeTab(tab); }));
      else if (!x.localTab && !x.readOnly) acts.push(act('Stop', 'danger', function () {
        confirmDlg('Stop the Claude running “' + t + '” in ' + ownerLabel(x) + '? What it is doing now is cut off; the conversation is kept.', 'Stop', true).then(function (ok) {
          if (ok) claudeStop(proj, x).then(function () { toast('Stopped', 'ok'); }).catch(fail);
        });
      }));
      return h('div', { class: 'run-row' + (kids ? ' parent' : ''), style: depth ? 'margin-inline-start:' + Math.min(depth, 4) * 22 + 'px' : null },
        h('i', { class: 'dot ' + (x.status === 'busy' ? 'busy' : 'ok'), title: x.status }),
        h('div', { class: 'run-main' },
          h('div', { class: 'st', dir: 'auto' }, kids ? h('span', { class: 'run-tag', title: 'Started the chats under it' }, 'parent · ' + plural(kids, 'chat')) : null, t),
          h('div', { class: 'sm' }, actionIcon(providerIcon(x.agent || 'claude')), /^codex/.test(x.agent) ? (x.agent === 'codex-server' ? ' Codex · server · ' : ' Codex · computer · ') : ' Claude · ', ownerLabel(x) + ' · ' + (x.status === 'busy' ? 'working' : x.status || 'running') +
            (x.started ? ' · since ' + agoShort(x.started) : '') + (x.updated ? ' · last activity ' + agoShort(x.updated) + ' ago' : ''))),
        h('div', { class: 'run-acts' }, acts));
    }
    function renderRunning() {
      var extras = peers.concat(external);
      var names = all ? Array.from(new Set(openChatProjects().concat(extras.map(function (x) { return x.project; })))).sort(function (a, b) { return (a === '') - (b === '') || a.localeCompare(b); }) : [p.name];
      var rows = [];
      names.forEach(function (n) {
        var list = openChats(n);
        extras.forEach(function (x) {
          if (x.project !== n || list.some(function (r) { return r.sessionId === x.sessionId && (r.agent || 'claude') === x.agent; })) return;
          list.push(Object.assign({}, x, { readOnly: true }));
        });
        if (!list.length) return;
        if (all) rows.push(h('div', { class: 'run-proj', style: '--pc:' + (n ? projectColor(n) : 'var(--line2)') }, pname(n), h('span', { class: 'muted' }, ' · ' + list.length)));
        window.SWChat.runTree(list).forEach(function (r) { rows.push(row(n, r.x, r.depth, r.kids)); });
      });
      if (!rows.length) rows.push(h('div', { class: 'muted' }, 'No open chats'));
      runBox.replaceChildren.apply(runBox, rows);
    }
    var codexPast = [];
    function renderPast() {
      if (!past) return;
      var q = filter.value.trim().toLowerCase();
      var shown = past.filter(function (c) { return !q || [c.title, c.first, c.last, c.proj].join(' ').toLowerCase().includes(q); })
        .concat(codexPast).sort(function (a, b) { return b.mtime - a.mtime; });
      if (!shown.length) { pastBox.replaceChildren(h('div', { class: 'muted' }, past.length ? 'No match' : 'No conversations yet')); return; }
      pastBox.replaceChildren.apply(pastBox, shown.map(function (c) {
        if (c.agent) return h('div', { class: 'sess' },
          h('button', { class: 'sess-main', onclick: function () {
            var tab = S.tabs.find(function (t) { return t.isChat && !t.gone && t.info.spec.agent === c.agent &&
              (t.sessionId === c.id || t.info.spec.resume === c.id); });
            if (tab) { md.close(); activate(tab); return; }
            var live = peers.concat(external).find(function (x) { return x.sessionId === c.id && x.agent === c.agent; });
            if (live) { watchSession(live); return; }
            md.close(); openSession({ kind: 'chat', project: c.proj, resume: c.id, agent: c.agent, title: c.title });
          } }, h('div', { class: 'st', dir: 'auto' }, actionIcon('codex'), ' ', c.title),
          h('div', { class: 'sm' }, (c.agent === 'codex' ? 'Codex · computer' : 'Codex · server') +
            (all ? ' · ' + pname(c.proj) : '') + ' · ' + window.SWChat.fmtTime(c.mtime)),
          h('div', { class: 'sm', dir: 'auto' }, c.snippet || c.last)));
        return h('div', { class: 'sess' },
          h('button', { class: 'sess-main', onclick: function () { md.close(); openSession(Object.assign({ kind: 'chat', project: c.proj, resume: c.id, title: 'Claude · ' + sessionTitle(c) }, c.where ? { adopt: c.dir } : {})); } },
            h('div', { class: 'st', dir: 'auto' }, runningConv(c.proj, c.id) ? h('span', { class: 'run-tag', title: 'Still running — opens the same Claude' }, 'running') : null, sessionTitle(c)),
            h('div', { class: 'sm' }, c.where ? h('span', { class: 'hfrom', title: c.where === 'shared' ? 'Made in the shared server folder (web / before own copies) — opening it here continues a copy'
              : 'Made on the computer ' + c.where + ' (its own server copy) — opening it here continues a copy' }, c.where === 'shared' ? 'shared' : '⚒ ' + c.where) : null,
              (c.where ? ' ' : '') + (all ? pname(c.proj) + ' · ' : '') + window.SWChat.fmtTime(c.mtime) + ' · ' + plural(c.prompts, 'message'))));
      }));
    }
    function loadCodex() {
      var request = ++generation, q = filter.value.trim();
      api('POST', 'codex-sessions', { project: all ? undefined : p.name, q: q }).then(function (d) {
        if (request !== generation) return;
        codexPast = d.sessions || [];
        warning.textContent = (d.errors || []).join(' · ');
        if (!q) external = codexPast.filter(function (c) { return c.active; }).map(function (c) {
          return { project: c.proj, agent: c.agent, sessionId: c.id, owner: c.source, name: c.title, status: 'open' };
        });
        renderRunning(); renderPast();
      }).catch(function (e) { if (request === generation) warning.textContent = e.message; });
    }
    function loadPeers() {
      api('GET', 'chat-presence').then(function (d) { peers = d.sessions || []; renderRunning(); }).catch(function () {});
    }
    filter.addEventListener('input', function () {
      generation++; codexPast = []; renderPast(); clearTimeout(searchTimer); searchTimer = setTimeout(loadCodex, 350);
    });
    var onRun = function () { renderRunning(); renderPast(); };
    window.addEventListener('sw-running', onRun);
    var md = openModal({ title: all ? 'Sessions — all projects' : 'Sessions — ' + p.name, body: [
      h('div', { class: 'sec-h' }, 'Open chats · Claude & Codex'), runBox,
      h('div', { class: 'sec-h' }, 'Earlier conversations'), warning, filter, h('div', { style: 'height:6px' }), pastBox],
      foot: [h('button', { class: 'btn', onclick: function (e) { chatMenu(p, e.currentTarget); md.close(); } }, all ? 'New chat (no project)' : 'New chat'),
        h('button', { class: 'btn', onclick: function () { md.close(); historyDialog(all ? '' : p.name, 'chats'); } }, 'Chat history'),
        h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')],
      onclose: function () { clearInterval(timer); clearTimeout(searchTimer); generation++; window.removeEventListener('sw-running', onRun); } });
    // earlier conversations: of this project, or of every project with a server folder (and home)
    var names = all ? S.projects.filter(hasRemote).map(function (x) { return x.name; }).concat(['']) : [p.name];
    Promise.all(names.map(function (n) {
      return api('GET', 'claude-sessions/' + encodeURIComponent(n)).then(function (d) {
        return (d.sessions || []).map(function (c) { return Object.assign({ proj: n }, c); });
      }).catch(function () { return []; });
    })).then(function (lists) {
      past = [].concat.apply([], lists).sort(function (a, b) { return b.mtime - a.mtime; });
      renderRunning(); renderPast();
    });
    loadCodex(); loadPeers(); renderRunning(); refreshRunning(true).then(renderRunning);
    timer = setInterval(function () { loadPeers(); refreshRunning(true); }, 3000);
  }

  function runningTotal() {
    return openChatProjects().reduce(function (n, k) { return n + openChats(k).length; }, 0);
  }

  function notify(title, body) {
    if (!S.settings.bellNotify || !document.hidden || !window.Notification || Notification.permission !== 'granted') return;
    try { new Notification(title, { body: body, icon: 'icon.svg' }); } catch (e) { /* ignore */ }
  }

  // a sound (or a voice: "shop: task done") when a chat you are not looking at changes state (sounds.js)
  function sound(kind, tab) {
    if (!window.SWSound) return;
    var pr = tab && tab.info && tab.info.spec && tab.info.spec.project ? project(tab.info.spec.project) : null;
    window.SWSound.play(kind, pr ? (pr.title || pr.name) : '');
  }

  // ▶ read: Persian made on the server when this device has no Persian voice (sounds.js)
  if (window.SWSound) window.SWSound.setServerVoice(function (engine, text) {
    return api('POST', 'tts', { engine: engine, text: text }).then(function (r) {
      return r.installing ? { installing: true } : { src: 'data:' + r.mime + ';base64,' + r.audio };
    });
  });

  // Settings → Sounds: one choice per kind, kept on this device only (saved with Save)
  function soundRows() {
    var SS = window.SWSound;
    if (!SS) return { el: null, save: function () {} };
    var cur = SS.get(), sels = {};
    var langSel = h('select', { class: 'inp snd-lang' }, SS.LANGS.map(function (l) { return h('option', { value: l[0] }, l[1]); }));
    langSel.value = cur.lang;
    var hint = h('small', { class: 'muted snd-hint' });
    function paintHint() {
      hint.textContent = langSel.value === 'fa' && !SS.hasVoice('fa') ? 'No Persian voice on this device — English is used.' : '';
    }
    langSel.addEventListener('change', paintHint);
    paintHint();
    var faSel = h('select', { class: 'inp snd-fa' }, SS.FA_VOICES.map(function (v) { return h('option', { value: v[0] }, v[1]); }));
    faSel.value = cur.faVoice;
    var faHint = h('small', { class: 'muted snd-hint' });
    function paintFa() {
      faHint.textContent = SS.hasVoice('fa') ? 'This device has a Persian voice: it is used.'
        : ({ piper: 'Made on your server; the text stays there.', edge: 'More natural; the text is sent to Microsoft.' })[faSel.value] || '';
    }
    faSel.addEventListener('change', paintFa);
    paintFa();
    var rows = SS.KINDS.map(function (k) {
      var sel = sels[k[0]] = h('select', { class: 'inp snd-mode' }, SS.MODES.map(function (m) { return h('option', { value: m[0] }, m[1]); }));
      sel.value = cur[k[0]];
      return h('div', { class: 'snd-row' }, h('span', { class: 'snd-name' }, k[1]), sel,
        h('button', { class: 'btn sm snd-try', title: 'Try it', onclick: function () {
          SS.unlock();
          SS.play(k[0], 'simab', { mode: sel.value === 'off' ? 'chime' : sel.value, lang: langSel.value });
        } }, '▶'));
    });
    var el = h('div', { class: 'snd' },
      h('div', { class: 'sec' }, 'Sounds'),
      h('div', { class: 'muted snd-help' }, 'On this device, when a chat you are not looking at finishes or needs you.'),
      rows, h('div', { class: 'snd-row' }, h('span', { class: 'snd-name' }, 'Voice language'), langSel, hint),
      h('div', { class: 'snd-row' }, h('span', { class: 'snd-name', title: 'Reads answers when this device has no Persian voice' },
        'Persian ▶ read'), faSel, faHint));
    return { el: el, save: function () {
      var s = { lang: langSel.value, faVoice: faSel.value };
      Object.keys(sels).forEach(function (k) { s[k] = sels[k].value; });
      SS.set(s);
    } };
  }

  function openEditor(p, where) {
    api('POST', 'editor', { project: p.name, where: where }).then(function () { toast('Opening VS Code…', 'ok'); }).catch(fail);
  }

  function copyText(t) {
    if (!t) return;
    navigator.clipboard.writeText(t).then(function () { toast('Copied ' + t, 'ok'); }).catch(fail);
  }
  // the server folder in full (~ becomes the real home on the server)
  function copyServerPath(p) {
    var r = p.remote || '';
    if (r !== '~' && r.indexOf('~/') !== 0) { copyText(r); return; }
    var done = function (home) { copyText(home ? home + r.slice(1) : r); };
    if (S.serverHome) { done(S.serverHome); return; }
    api('GET', 'server-ls?path=' + encodeURIComponent('~/') + '&project=' + encodeURIComponent(p.name)).then(function (d) {
      S.serverHome = d.home || '';
      done(S.serverHome);
    }).catch(function () { done(''); });
  }

  function openFolder(p) {
    api('POST', 'open-folder/' + encodeURIComponent(p.name)).then(function (d) { toast('Opened ' + d.path, 'ok'); }).catch(fail);
  }

  // where a local path really is (~ = the user folder), shown under the field
  function fullLocal(v) {
    v = (v || '').trim();
    if (!v || !S.home) return v;
    var sep = S.home.indexOf('\\') >= 0 ? '\\' : '/';
    if (v === '~') return S.home;
    if (/^~[\\/]/.test(v)) return S.home.replace(/[\\/]$/, '') + sep + v.slice(2).replace(/[\\/]/g, sep);
    return sep === '\\' ? v.replace(/\//g, '\\') : v;
  }

  // a local folder field: Browse… (the system's folder dialog) and the full path under it
  function localFolderField(label, input) {
    var hint = h('div', { class: 'muted mono', style: 'font-size:11px;margin-top:4px;word-break:break-all' });
    function upd() { var f = fullLocal(input.value); hint.textContent = f ? '→ ' + f : ''; }
    input.addEventListener('input', upd);
    input._upd = upd;
    var browse = h('button', { class: 'btn', type: 'button', title: 'Choose the folder', style: 'flex:none', onclick: function () {
      browse.disabled = true;
      api('POST', 'pick-folder', { start: fullLocal(input.value) }).then(function (d) {
        if (d.path) { input.value = d.path; delete input.dataset.auto; upd(); }
      }).catch(fail).then(function () { browse.disabled = false; });
    } }, 'Browse…');
    upd();
    return h('div', { class: 'field' }, h('label', null, label), h('div', { style: 'display:flex;gap:6px' }, input, browse), hint);
  }

  // Sync guard pause: the folders looked wrong (missing marker, nearly empty side, mass delete). Resume anyway asks first.
  function guardApprove(p, done) {
    var g = (p.sync && p.sync.guard) || p.guard || {};
    var go = h('button', { class: 'btn danger', onclick: function () {
      go.disabled = true;
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/approve').then(function () {
        md.close(); toast(p.name + ': sync resumed', 'ok'); setTimeout(refreshProjects, 600); if (done) done();
      }).catch(function (e) { go.disabled = false; fail(e); });
    } }, 'Resume anyway');
    var md = openModal({ title: 'Resume ' + p.name + '?', body: [
      h('div', { class: 'add-err' }, g.reason || 'The sync guard paused this project.'),
      h('div', { class: 'muted', style: 'font-size:12.5px;margin-top:10px' },
        'Resuming sends what is missing on one side as deletes to the other. First check the folder on this computer is the right one and fully there (disk mounted). A snapshot of the server folder is taken before resuming.')],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Keep paused'), go] });
  }

  // Check again: a normal resume — the guard checks both folders again and resumes only when they look right
  function guardRecheck(p, btn, done) {
    if (btn) btn.disabled = true;
    api('POST', 'sync/' + encodeURIComponent(p.name) + '/resume').then(function () {
      toast(p.name + ': looks right now, sync resumed', 'ok'); setTimeout(refreshProjects, 600); if (done) done();
    }).catch(function (e) { if (btn) btn.disabled = false; fail(e); if (done) done(); });
  }

  function syncAction(p, action) {
    api('POST', 'sync/' + encodeURIComponent(p.name) + '/' + action).then(function () {
      toast({ flush: 'Syncing…', pause: 'Sync paused', resume: 'Sync resumed' }[action], 'ok');
      setTimeout(refreshProjects, 600);
    }).catch(fail);
  }

  // projects in the list (added on another device) that have no copy on this computer yet
  function notSyncedHere(p) {
    return !S.web && p.source !== 'mutagen' && !!p.remote && !p.localExists && !p.localOnly && !p.elsewhere
      && p.remote.indexOf('~/.simab-mnt/') !== 0;
  }
  // Sync to this computer: download each one from the server and keep it in sync (same name, its own folder here)
  function syncHereDialog(list) {
    var rows = list.map(function (p) {
      var inp = h('input', { class: 'inp mono', value: '~/' + p.remote.replace(/\/+$/, '').split('/').pop() });
      var on = h('input', { type: 'checkbox', checked: true });
      return { p: p, inp: inp, on: on, el: h('div', { class: 'sync-here-row' },
        list.length > 1 ? h('label', { class: 'check' }, on, h('span', null, p.name, h('small', null, p.remote))) : null,
        localFolderField(list.length > 1 ? 'Folder on this computer' : 'Put “' + p.name + '” on this computer at', inp)) };
    });
    var git = h('input', { type: 'checkbox', checked: false });
    var errBox = h('div', { class: 'add-err hidden' });
    // a folder that already has files: offered only after the script refused it, never by default
    var merge = h('input', { type: 'checkbox' });
    var mergeRow = h('label', { class: 'check hidden' }, merge, h('span', null, 'Merge with the files already in the folder',
      h('small', null, 'Files that differ on both sides become conflicts — nothing is overwritten.')));
    var go = h('button', { class: 'btn primary', onclick: function () {
      var todo = rows.filter(function (r) { return r.on.checked; });
      if (!todo.length) return;
      go.disabled = true;
      go.textContent = 'Setting up…';
      errBox.classList.add('hidden');
      var bad = [];
      todo.reduce(function (chain, r) {
        return chain.then(function () {
          return api('POST', 'add-project', { mode: 'download', remote: r.p.remote, name: r.p.name, local: r.inp.value.trim(), git: git.checked, merge: merge.checked })
            .then(function () { r.on.checked = false; r.el.classList.add('done'); })
            .catch(function (e) {
              if (/Not merging automatically/.test(e.message)) mergeRow.classList.remove('hidden');
              bad.push(r.p.name + ': ' + e.message);
            });
        });
      }, Promise.resolve()).then(function () {
        refreshProjects();
        if (!bad.length) { md.close(); toast(plural(todo.length, 'project') + ': downloading in the background — progress shows under each project', 'ok', { timeout: 7000 }); return; }
        go.disabled = false;
        go.textContent = 'Try again';
        errBox.textContent = bad.join('\n');
        errBox.classList.remove('hidden');
      });
    } }, list.length > 1 ? 'Sync ' + plural(list.length, 'project') : 'Download & sync');
    var md = openModal({ title: 'Sync to this computer', body: [
      h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:10px' }, 'Downloads from the server, then keeps both sides in sync. Use a new or empty folder.'),
      h('div', { class: 'sync-here-list' }, rows.map(function (r) { return r.el; })),
      h('label', { class: 'check' }, git, h('span', null, 'Sync the .git folders too', h('small', null, 'Off: Git runs on the server only. On: Git works the same on both sides.'))),
      errBox, mergeRow], foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
  }

  // Settings → From your other computers: sync every project here at once; copy another computer's
  // starter messages, names, colours and run commands into the projects this one has
  // "Move everything to the shared folder": when only the shared folder's own work is in the way the server asks
  // (r.ask); "Move anyway" sends force — this computer's copy wins, the old is kept in the backup. null = cancelled
  function mergeCopyApi(name, body) {
    return api('POST', 'sync/' + encodeURIComponent(name) + '/merge-copy', body).then(function (r) {
      if (!r.ask) return r;
      return confirmDlg(name + ': the shared folder has work your copy does not have — ' + r.ask.join('; ')
        + '. Move anyway? Your copy wins; what it replaces in the shared folder (files and its git) is kept in the backup (Sync → Computers → Old copies and backups).',
        'Move anyway', true).then(function (ok) { return ok ? mergeCopyApi(name, { force: true }) : null; });
    });
  }
  // Settings → Sync: every project with more than one server folder (the shared one + <folder>@<computer> copies).
  // This computer's copy: "Use the shared folder" (it becomes the reference, see mergeCopyApi). Another computer's
  // copy: removed here only when nobody used it for 30 days and all is pushed, else from that computer's app
  function copiesBox() {
    var box = h('div', { class: 'copies-box' }, h('div', { class: 'muted' }, 'Reading server copies…'));
    var synced = (S.projects || []).filter(function (p) { return p.source === 'mutagen' && p.remote; });
    var found = {}, busy = false;
    function line(p, c) {
      var month = Date.now() / 1000 - 30 * 86400;
      var acts = [];
      if (p.copyOf) acts.push(h('button', { class: 'btn sm primary', disabled: busy, onclick: function () { moveAll([p]); } }, 'Use the shared folder…'));
      c.folders.forEach(function (f) {
        if (f.mine || !f.copy) return;
        var used = f.who.filter(function (w) { return w.online || (w.seen || 0) > month; })[0];
        var clean = f.repos.every(function (r) { return !r.dirty && !r.ahead; });
        acts.push(h('button', { class: 'btn sm danger', disabled: busy || !!used || !clean, title: used ? (used.name || 'A computer') + ' still works in it — move it from that computer’s app'
          : !clean ? 'Something in it is not committed or not pushed' : 'Moves it to ~/.cache/simabworkspace/removed-copies on the server', onclick: function () {
          confirmDlg('Put aside ' + f.folder + '? It moves to ~/.cache/simabworkspace/removed-copies on the server (delete it there from Sync → Computers).', 'Put aside', true).then(function (ok) {
            if (!ok) return;
            api('POST', 'sync/' + encodeURIComponent(p.name) + '/remove-copy', { copy: f.copy }).then(function () { toast(f.folder + ' put aside', 'ok'); load(); }).catch(fail);
          });
        } }, 'Remove @' + f.copy));
      });
      var where = c.folders.map(function (f) {
        var who = f.who.map(function (w) { return w.here ? 'this computer' : w.web ? 'Web' : w.name; }).join(', ');
        return (f.copy ? '@' + f.copy : 'shared') + (who ? ' (' + who + ')' : '');
      }).join(' · ');
      return h('div', { class: 'svc' }, h('span', null, h('b', null, p.title || p.name), h('small', { class: 'muted' }, ' ' + where)), h('span', { class: 'grow' }), acts);
    }
    function draw() {
      var list = synced.filter(function (p) { var c = found[p.name]; return c && (p.copyOf || c.folders.length > 1); });
      var left = synced.filter(function (p) { return !found[p.name]; }).length;
      var mine = list.filter(function (p) { return p.copyOf; });
      box.replaceChildren.apply(box, [
        h('div', { class: 'svc' }, h('span', { class: 'muted' }, list.length ? plural(list.length, 'project') + ' with server copies — each copy takes disk space on the server'
          : left ? 'Reading server copies…' : 'No server copies: every project uses one shared folder'),
          mine.length ? h('button', { class: 'btn sm primary', disabled: busy, onclick: function () { moveAll(mine); } }, 'Use the shared folder for all ' + mine.length + '…') : null),
        h('div', null, list.map(function (p) { return line(p, found[p.name]); })),
        left && list.length ? h('div', { class: 'muted', style: 'font-size:12px' }, 'Reading ' + plural(left, 'more project') + '…') : null].filter(Boolean));
    }
    function moveAll(ps) {
      confirmDlg('Move ' + (ps.length > 1 ? 'this computer’s copies of ' + plural(ps.length, 'project') : 'this computer’s copy of ' + (ps[0].title || ps[0].name))
        + ' into the shared folder and use only that? Your copy becomes the reference: files (also not committed), git and Claude chats move; no commit or push is made. '
        + 'Close their chats and terminals first. Replaced files are backed up; the old copy is put aside (delete it from Sync → Computers).', 'Move', false).then(function (ok) {
        if (!ok) return;
        busy = true; draw();
        var done = [], bad = [];
        (function next(i) {
          if (i >= ps.length) {
            busy = false;
            if (done.length) toast('Now in the shared folder: ' + done.join(', '), 'ok', { timeout: 10000 });
            if (bad.length) toast(bad.join('\n'), 'err', { sticky: true });
            refreshProjects(); load();
            return;
          }
          var n = ps[i].name;
          mergeCopyApi(n, {}).then(function (r) {
            if (r && r.removed) done.push(n);
            else if (r) bad.push(n + ': uses the shared folder, but the old copy was kept — ' + r.why);
          }).catch(function (e) { bad.push(n + ': ' + e.message); }).then(function () { next(i + 1); });
        })(0);
      });
    }
    function load() {
      found = {};
      draw();
      var q = synced.slice();
      function one() {
        var p = q.shift();
        if (!p) return;
        api('GET', 'sync/' + encodeURIComponent(p.name) + '/computers').then(function (c) { found[p.name] = c; })
          .catch(function () { found[p.name] = { folders: [] }; }).then(function () { if (!busy) draw(); one(); });
      }
      one(); one(); one();
    }
    if (synced.length) load(); else draw();
    return box;
  }
  function otherPcsRow() {
    var notHere = (S.projects || []).filter(notSyncedHere);
    return h('div', { class: 'svc' },
      h('span', { class: 'muted' }, notHere.length ? plural(notHere.length, 'project') + ' not on this computer yet' : 'Every project is on this computer'),
      notHere.length ? h('button', { class: 'btn sm', onclick: function () { syncHereDialog(notHere); } }, 'Sync all to this computer…') : null,
      h('button', { class: 'btn sm', onclick: copyFromDialog }, 'Copy from another computer…'));
  }
  function copyFromDialog() {
    var KINDS = [['starter', 'Starter messages'], ['commands', 'Run commands'], ['title', 'Names'], ['color', 'Colours']];
    var pick = h('select', { class: 'inp' });
    var list = h('div', { class: 'sync-here-list' }, h('div', { class: 'muted' }, 'Loading…'));
    var kinds = KINDS.map(function (k) { return { k: k[0], el: h('input', { type: 'checkbox', checked: true }), label: k[1] }; });
    var rows = [], devs = [];
    var go = h('button', { class: 'btn primary', disabled: true }, 'Copy');
    function draw() {
      var d = devs.filter(function (x) { return x.id === pick.value; })[0];
      rows = [];
      var here = d ? d.projects.filter(function (p) { return p.here; }) : [];
      list.replaceChildren.apply(list, here.length ? here.map(function (p) {
        var on = h('input', { type: 'checkbox', checked: true });
        var what = [p.starter ? 'starter' : '', p.commands ? plural(p.commands, 'command') : '', p.title ? 'name' : '', p.color ? 'colour' : ''].filter(Boolean).join(' · ');
        rows.push({ p: p, on: on });
        return h('label', { class: 'check' }, on, h('span', null, p.here, h('small', null, what || 'nothing set there')));
      }) : [h('div', { class: 'muted' }, d ? 'None of its projects is on this computer — sync them first' : 'No other computer has shared its projects yet')]);
      go.disabled = !rows.length;
    }
    pick.addEventListener('change', draw);
    go.addEventListener('click', function () {
      var ks = kinds.filter(function (k) { return k.el.checked; }).map(function (k) { return k.k; });
      var rs = rows.filter(function (r) { return r.on.checked; }).map(function (r) { return r.p.remote; });
      if (!ks.length || !rs.length) return;
      go.disabled = true;
      api('POST', 'copy-from', { dev: pick.value, kinds: ks, remotes: rs }).then(function (x) {
        var d = x.done || {}, n = Object.keys(d).reduce(function (a, k) { return a + d[k]; }, 0);
        md.close();
        refreshProjects();
        toast(n ? 'Copied: ' + KINDS.filter(function (k) { return d[k[0]]; }).map(function (k) { return d[k[0]] + ' ' + k[1].toLowerCase(); }).join(', ') : 'Nothing new to copy', 'ok');
      }).catch(function (e) { go.disabled = false; fail(e); });
    });
    var md = openModal({ title: 'Copy from another computer', body: [
      h('div', { class: 'field' }, h('label', null, 'From'), pick),
      h('div', { class: 'row', style: 'gap:12px;flex-wrap:wrap;margin:6px 0 10px' }, kinds.map(function (k) { return h('label', { class: 'check' }, k.el, h('span', null, k.label)); })),
      list,
      h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Run commands are added, never replaced.')],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
    api('GET', 'copy-from').then(function (x) {
      devs = x.devices || [];
      pick.replaceChildren.apply(pick, devs.map(function (d) { return h('option', { value: d.id }, d.name); }));
      if (devs.length) pick.value = devs[0].id;
      draw();
    }).catch(function (e) { list.replaceChildren(h('div', { class: 'add-err' }, e.message)); });
  }

  function runCommand(p, c) {
    var t = runningCmd(p.name, c.id);
    if (t) { t.stop(); return; }
    openSession({ kind: 'run', project: p.name, cmdId: c.id });
  }

  function hasRemote(p) { return !!p.remote && serverReady(); }
  function openFiles(p) { return openSession({ kind: 'files', project: p.name }); }
  // sidebar "Files" button under Usage: opens the Files tab of the active tab's project (same as ⋯ → Files)
  function filesBtnProject() {
    var n = S.active && S.active.info && S.active.info.spec && S.active.info.spec.project;
    var p = n ? project(n) : null;
    return p && (hasRemote(p) || p.localExists) ? p : null;
  }
  function renderFilesBtn() {
    var b = $('#side-files-btn'), p = filesBtnProject();
    if (!b) return;
    b.classList.toggle('hidden', !p);
    b.replaceChildren.apply(b, p ? [h('b', null, 'Files'), h('span', null, p.name)] : []);
  }
  function openTerminal(p) { openSession({ kind: 'shell', where: hasRemote(p) && !p.localOnly ? 'server' : 'local', project: p.name }); }
  function openCode(p) { openEditor(p, hasRemote(p) ? 'server' : 'local'); }

  // In the web version the things that need your own computer stay visible but disabled,
  // so people know the installed app has them.
  var APP_ONLY = 'Only in the installed app (on your computer)';
  var WEB_HIDDEN = ['Local terminal', 'Open folder', 'Copy local path', 'VS Code on server', 'VS Code, local folder', 'Port forwarding…', 'Check for updates', 'Quit'];
  function webItems(items) {
    if (!S.web) return items;
    return items.map(function (it) {
      return it && it.label && WEB_HIDDEN.indexOf(it.label) >= 0 ? Object.assign({}, it, { disabled: true, k: 'installed app', action: function () {} }) : it;
    });
  }

  function dockerCount(name) {
    var d = S.docker[name];
    return d && d.total ? d.running + '/' + d.total + (d.bad ? ' · ' + d.bad + ' down' : '') : '';
  }
  function tunnelCount(name) {
    var t = projectTunnels(name);
    return t.length ? t.filter(function (x) { return x.state === 'up'; }).length + '/' + t.length : '';
  }

  function canMakeLocal(p) {
    return !S.web && p.localExists && p.local && p.remote && !p.localOnly && ['mutagen', 'manual'].includes(p.source);
  }

  function makeLocal(p, done) {
    var error = h('div', { class: 'add-err hidden' });
    var go = h('button', { class: 'btn primary', onclick: function () {
      go.disabled = true;
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/local-only', { local: p.local, remote: p.remote }).then(function () {
        md.close();
        if (done) done();
        toast(p.name + ' · Local only', 'ok');
        refreshProjects();
      }).catch(function (e) { go.disabled = false; error.textContent = e.message; error.classList.remove('hidden'); });
    } }, 'Switch to Local only');
    var md = openModal({ title: 'Local only · ' + p.name, body: [
      h('p', null, 'Stop syncing on this computer and use the local folder without a server mount. New commands run here. Existing tabs keep their current connection.'),
      h('div', { class: 'sec' }, 'Working folder'), h('div', { class: 'mono', dir: 'auto' }, fullLocal(p.local)),
      h('div', { class: 'sec' }, 'Server folder kept separately'), h('div', { class: 'mono', dir: 'auto' }, p.remote),
      h('p', { class: 'muted' }, 'Files are not copied or deleted. Server-only changes stay there. Check pending changes before switching.'), error],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
  }

  function projectMenu(p, anchor) {
    var sync = p.source === 'mutagen';
    var r = hasRemote(p);
    menuAt(anchor, webItems([
      { header: 'Chat & history', icon: 'chat' },
      p.deviceOnly ? { icon: 'codex', label: 'New chat', disabled: !p.localExists, action: function () { chatMenu(p, anchor); } } :
      { icon: providerIcon(chatName()), label: 'New chat', disabled: !r, action: function () { openSession({ kind: 'chat', project: p.name }); } },
      { icon: 'history', label: 'Continue last chat', disabled: !r, action: function () { resumeLatest(p.name); } },
      { icon: 'history', label: 'History…', action: function () { historyDialog(p.name); } },
      { icon: 'chat', label: 'Sessions · Claude & Codex…', k: openChats(p.name).length ? openChats(p.name).length + ' open' : '', action: function () { claudeSessionsDialog(p); } },
      { icon: 'edit', label: 'Starter message…', disabled: !r && !p.deviceOnly && !p.local, k: p.starter ? 'on' : '', action: function () { starterDialog(p); } },
      { icon: 'claude', label: 'Claude text terminal (TUI)', disabled: !r || !!p.localOnly, action: function () { openSession({ kind: 'claude', where: 'server', project: p.name }); } },
      { header: 'Files & editors', icon: 'files' },
      { icon: 'files', label: 'Files', disabled: !r && !p.localExists, action: function () { openFiles(p); } },
      { icon: 'files', label: 'Open folder', k: p.localExists ? '' : 'not synced', disabled: !p.localExists, action: function () { openFolder(p); } },
      { icon: 'code', label: 'VS Code on server', disabled: !r, action: function () { openEditor(p, 'server'); } },
      { icon: 'code', label: 'VS Code, local folder', disabled: !p.localExists, action: function () { openEditor(p, 'local'); } },
      { icon: 'copy', label: 'Copy server path', disabled: !r, action: function () { copyServerPath(p); } },
      { icon: 'copy', label: 'Copy local path', disabled: !p.localExists, action: function () { copyText(fullLocal(p.local)); } },
      { header: 'Source control & tasks', icon: 'git' },
      { icon: 'git', label: 'Git…', action: function () { gitDialog(p); } },
      { icon: 'git', label: 'Changes — review, commit', disabled: !r && !p.localExists, action: function () { openSession({ kind: 'changes', project: p.name }); } },
      { icon: 'tasks', label: 'Tasks', k: taskCount(p.name), action: function () { openTasks(p.name); } },
      { header: 'Terminals & commands', icon: 'terminal' },
      { icon: 'terminal', label: 'Server terminal', disabled: !r || !!p.localOnly, action: function () { openSession({ kind: 'shell', where: 'server', project: p.name }); } },
      S.web ? { icon: 'terminal', label: 'Terminal on your computer', disabled: !S.remoteOnline, k: S.remoteOnline ? '' : 'not connected', action: function () { window.SWComputers.ensureUnlock().then(function (ok) { if (ok) openSession({ kind: 'pcterm', project: p.name }); }); } }
        : { icon: 'terminal', label: 'Local terminal', disabled: !p.localExists, action: function () { openSession({ kind: 'shell', where: 'local', project: p.name }); } },
      { icon: 'code', label: 'Run commands…', action: function () { editCommands(p); } },
      { icon: 'settings', label: 'Commands run on…', disabled: !r, k: window.SWComputers ? window.SWComputers.menuLabel(p.name) : '', action: function () { if (window.SWComputers) window.SWComputers.open(p.name); } },
      { header: 'Sync & networking', icon: 'network' },
      canMakeLocal(p) ? { icon: 'box', label: 'Switch to Local only…', action: function () { makeLocal(p); } } : null,
      sync ? { id: 'Sync…', icon: 'sync', label: 'Sync…', k: (p.sync && p.sync.guard ? 'paused by guard' : p.sync && p.sync.conflicts ? plural(p.sync.conflicts, 'conflict') : p.sync ? p.sync.label : ''),
        action: function () { syncDetails(p); } } : null,
      notSyncedHere(p) ? { icon: 'sync', label: 'Sync to this computer…', action: function () { syncHereDialog([p]); } } : null,
      { icon: 'box', label: 'Docker containers…', disabled: !r, k: dockerCount(p.name), action: function () { dockerDialog(p); } },
      { icon: 'network', label: 'Port forwarding…', disabled: !r, k: tunnelCount(p.name), action: function () { tunnelsDialog(p); } },
      { icon: 'network', label: 'Share a port on your domain…', k: shareCount(p.name), action: function () { shareAddDialog(p.name); } },
      { header: 'Project settings', icon: 'settings' },
      { icon: 'edit', label: 'Rename…', action: function () { renameProject(p); } },
      { icon: 'settings', label: 'Group…', k: p.group || '', action: function () { groupDialog(p); } },
      { icon: 'settings', label: 'Colour…', action: function () { colorDialog(p); } },
      { icon: 'remove', label: 'Remove…', action: function () { removeProjectDialog(p); } },
      { header: 'AI tools', icon: 'code' },
      { icon: 'code', label: 'Skills…', disabled: !r, action: function () { skillsDialog(p); } },
    ].concat(agentItems(p, ''))), { star: 'menu', grouped: true });
  }

  // the Chat button: which AI the new chat talks to — Claude on the server, or one on the user's computer
  function chatMenu(p, anchor) {
    var r = !p || hasRemote(p);
    var link = !S.web && p && p.deviceOnly && p.localExists && serverReady();
    var items = [{ header: 'New chat' + (p ? ' · ' + p.name : ' (no project)') }];
    var preferred = claudeDefault() ? 'claude' : S.web ? 'codex-server' : S.settings.chatProvider;
    var providers = ['claude', 'codex-server'];
    if (!S.web && (!p || p.localExists)) providers.push('codex');
    if (providers.includes(preferred)) providers.unshift(providers.splice(providers.indexOf(preferred), 1)[0]);
    providers.forEach(function (id) {
      items.push({ icon: providerIcon(id), label: id === 'claude' ? 'Claude' : 'Codex', k: id === 'codex' ? '⌂ this computer' : 'server',
        disabled: id !== 'codex' && !r && !link, action: function () {
          var spec = { kind: 'chat', project: p ? p.name : undefined };
          if (id === 'claude') spec.provider = 'claude';
          else spec.agent = id;
          if (id === 'codex' || !link) return openSession(spec);
          if (!S.pc || !S.pc.on) {
            toast('Connect this computer to use server chats.', 'warn');
            if (window.SWComputers) SWComputers.open();
            return;
          }
          confirmDlg('Let server chats access ' + p.local + ' while this computer is connected? Files stay on this computer. No sync or copy.', 'Connect folder')
            .then(function (yes) {
              if (!yes) return;
              return api('POST', 'pc/local', { name: p.name, local: p.local, connectExisting: true }).then(function (d) {
                return refreshProjects().then(function () {
                  if (d.mount !== 'ok') return toast(d.mount || 'Folder not connected. Reconnect this computer.', 'warn');
                  return openSession(spec);
                });
              });
            }).catch(fail);
        } });
    });
    agentItems(p, '').forEach(function (it) {
      var m = /^New chat: (.*)$/.exec(it.label || '');
      if (!S.web && m && m[1] === 'Codex') return;
      items.push(m ? Object.assign({}, it, { label: m[1], k: it.k || (it.disabled ? it.k : '⌂ this computer') }) : it);
    });
    if (window.SWAgents && SWAgents.list().some(function (a) { return a.on; })) items.push('-', { icon: 'settings', label: 'Other AI settings…', action: function () { try { localStorage.setItem('sw-set-tab', 'AI'); } catch (e) { /* private mode */ } settingsDialog(); } });
    menuAt(anchor, items, { picker: true });
  }

  // other AI agents (agents.js): they work in the project's folder on the user's computer
  function agentItems(p, prefix) {
    if (!window.SWAgents) return [];
    var here = S.web || !p || p.localExists;
    return SWAgents.items(p ? p.name : '', prefix).map(function (it) {
      return here || !/^(.*: )?New chat/.test(it.label) ? it : Object.assign({}, it, { disabled: true, k: 'no copy here' });
    });
  }



  // remove a project: from the list only, or also delete its folder on the server and/or this computer
  function workspaceDevices() {
    var body = h('div'), md = openModal({ title: 'Workspace computers', body: body });
    function load(action, key) {
      api('POST', 'workspace-devices', { action: action, key: key }).then(function (d) {
        if (action !== 'list') refreshProjects();
        body.replaceChildren(h('p', { class: 'muted' }, 'Removing a computer stops workspace sharing. Files and separate access credentials stay unchanged.'));
        function row(label, button, act, id) {
          body.append(h('div', { style: 'margin:12px 0;overflow-wrap:anywhere' }, label, ' ',
            h('button', { class: 'btn sm', onclick: function () {
              confirmDlg(button + ' — ' + label + '?', button, act === 'forget').then(function (ok) {
                if (ok) load(act, id);
              });
            } }, button)));
        }
        var names = d.devices.map(function (v) { return v.name.toLowerCase(); });
        d.devices.forEach(function (v) {
          var age = Date.now()/1000 - v.at, duplicate = names.indexOf(v.name.toLowerCase()) !== names.lastIndexOf(v.name.toLowerCase());
          row(v.name + ' · ' + v.id.slice(-6) + ' · ' + (age < 90 ? 'Online' : 'Offline') +
            ' · ' + new Date(v.at*1000).toLocaleString() + (duplicate ? ' · Similar name' : '') +
            (age > 7*86400 ? ' · Inactive' : '') + ' — ' + (v.projects.join(', ') || 'No projects'), 'Remove', 'forget', v.id);
        });
        if (!d.devices.length) body.append(h('p', null, 'No other computers'));
        Object.keys(d.removed.devices).forEach(function (id) {
          row(d.removed.devices[id] + ' · ' + id.slice(-6), 'Reconnect', 'reconnect', id);
        });
        Object.keys(d.removed.projects).forEach(function (path) { row(path, 'Restore', 'restore', path); });
      }).catch(fail);
    }
    load('list');
  }

  function removeProjectDialog(p) {
    var sides = [], shared = p.source === 'shared';
    if (!shared && p.remote && !p.localOnly) sides.push(['server', 'Delete the folder on the server too', p.remote]);
    if (!S.web && p.localExists) sides.push(['local', 'Delete the folder on this computer too', fullLocal(p.local)]);
    var boxes = {}, go, md;
    function picked() { return sides.filter(function (x) { return boxes[x[0]].checked; }).map(function (x) { return x[0]; }); }
    function upd() { var n = picked().length; go.textContent = n ? 'Remove and delete' : 'Remove from list'; }
    go = h('button', { class: 'btn danger', onclick: function () {
      var w = picked(), body = { server: w.indexOf('server') >= 0, local: w.indexOf('local') >= 0 };
      go.disabled = true;
      api('POST', 'remove-project/' + encodeURIComponent(p.name), body).then(function (r) {
        md.close();
        if (r.errors && r.errors.length) toast(p.name + ': ' + r.errors.join('; '), 'err');
        else toast(p.name + ' removed' + (w.length ? ' and deleted' : ''), 'ok');
        refreshProjects();
      }).catch(function (e) { go.disabled = false; fail(e); });
    } }, 'Remove from list');
    var body = h('div', null,
      h('div', null, 'Remove “' + (p.title || p.name) + '” from the list?' + (p.source === 'mutagen' ? ' Its sync stops.' : '') + (shared ? ' Only here: it stays on ' + (p.sharedFrom || 'the device that added it') + '.' : '')),
      sides.map(function (x) {
        var cb = boxes[x[0]] = h('input', { type: 'checkbox', onchange: upd });
        return h('label', { class: 'check', style: 'margin:8px 0 0', title: x[2] }, cb, x[1]);
      }),
      h('div', { class: 'muted', style: 'margin-top:8px' }, sides.length ? 'Nothing ticked: files stay where they are. Deleting cannot be undone.' : 'Files are not touched.'));
    if (p.remote && !p.endpoint?.host) body.append(h('button', { class: 'btn danger', onclick: function () {
      confirmDlg('Remove ' + p.remote + ' from all workspace lists? Files and sync jobs stay in place.', 'Remove from all devices', true).then(function (ok) {
        if (ok) api('POST', 'workspace-devices', { action: 'hide', key: p.name }).then(function () {
          md.close(); refreshProjects();
        }).catch(fail);
      });
    } }, 'Remove from all devices'));
    md = openModal({ title: 'Remove project', size: 'sm', body: body,
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
  }

  // ------------------------------------------------------------------ image preview
  function viewImage(src) {
    var ov = h('div', { class: 'lightbox', title: 'Click or Esc to close' }, h('img', { src: src, alt: '' }));
    var rec = { close: function () { var i = modalStack.indexOf(rec); if (i >= 0) modalStack.splice(i, 1); ov.remove(); } };
    ov.addEventListener('click', rec.close);
    modalStack.push(rec);
    $('#modal-root').append(ov);
  }

  // ------------------------------------------------------------------ history of what you did
  var HIST_KIND = {
    prompt: ['✳', 'Claude'], chat: ['✳', 'chat'], 'claude-tui': ['✳', 'Claude (terminal)'], 'claude-stop': ['✳', 'Claude stopped'],
    run: ['▶', 'run'], 'run-exit': ['■', 'finished'], terminal: ['›', 'terminal'],
    'git-commit': ['⎇', 'commit'], 'git-push': ['⎇', 'push'], 'git-pull': ['⎇', 'pull'], 'git-fetch': ['⎇', 'fetch'], 'git-switch': ['⎇', 'branch'], 'git-resolve': ['⎇', 'resolved'], 'git-merge-abort': ['⎇', 'merge aborted'],
    'docker-logs': ['▣', 'logs'], 'docker-shell': ['▣', 'container shell'], 'docker-rebuild': ['▣', 'rebuild'],
    'docker-start': ['▣', 'start'], 'docker-stop': ['▣', 'stop'], 'docker-restart': ['▣', 'restart'], 'docker-crash': ['▣', 'crashed'],
    tunnels: ['⇄', 'ports'],
    vscode: ['◇', 'VS Code'], 'sync-flush': ['⇅', 'sync'], 'sync-pause': ['⇅', 'sync'], 'sync-resume': ['⇅', 'sync'],
    'project-remove': ['×', 'removed']
  };

  function dayLabel(t) {
    var d = new Date(t * 1000), now = new Date();
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  }

  function claudeInTerminal(projectName, sessionId, title) {
    return openSession({ kind: 'claude', where: 'server', project: projectName, resume: sessionId || '', claudeMode: sessionId ? 'new' : 'continue',
      title: title ? 'Claude · ' + title.slice(0, 40) + ' · terminal' : '' });
  }

  function historyActions(it) {
    var p = project(it.project);
    var out = [];
    var claude = it.kind === 'prompt' || it.kind === 'chat' || it.kind === 'claude-tui';
    if (claude && it.session) {
      out.push({ label: 'Open', title: 'Open this conversation here, with its messages, and continue it', fn: function () {
        openSession({ kind: 'chat', project: it.project, resume: it.session, agent: it.agent, dev: it.dev, title: (it.agent ? (/^codex/.test(it.agent) ? 'Codex' : it.agent) : 'Claude') + ' · ' + (it.title || it.text).slice(0, 40) });
      } });
    } else if (claude && !it.agent && p && hasRemote(p)) {
      out.push({ label: 'Open', title: 'Continue the last conversation of this project', fn: function () { resumeLatest(it.project); } });
    }
    if ((it.kind === 'run' || it.kind === 'run-exit') && it.cmdId && p && p.commands.some(function (c) { return c.id === it.cmdId; }))
      out.push({ label: 'Run again', fn: function () { openSession({ kind: 'run', project: it.project, cmdId: it.cmdId }); } });
    if (it.kind === 'terminal') out.push({ label: 'Open', fn: function () { openSession({ kind: 'shell', where: it.where || 'server', project: it.project }); } });
    if (it.kind.indexOf('git-') === 0 && p) out.push({ label: 'Git', fn: function () { gitDialog(p); } });
    if (it.kind.indexOf('docker-') === 0 && p) out.push({ label: 'Docker', fn: function () { dockerDialog(p); } });
    return out;
  }

  // where a History row was done: this device, another computer (⚒ name) or the web on the server
  function isHere(it) { return !it.from || it.from.here; }
  function histFrom(it) {
    var f = it.from;
    if (!f) return null;
    var label = f.web ? 'Web' : '⚒ ' + f.name;
    return h('span', { class: 'hfrom' + (f.here ? ' here' : ''), title: f.here ? 'Done here (' + label + ')'
      : f.web ? 'Done on the web version (on the server)' : 'Done on the computer ' + f.name }, f.here ? 'here' : label);
  }

  function historyDialog(onlyProject, agent) {
    var list = h('div', { class: 'hist' }, h('div', { class: 'muted' }, 'Loading…'));
    var q = h('input', { class: 'inp', placeholder: 'Search what you did…', dir: 'auto', autofocus: true });
    var proj = h('select', { class: 'inp', style: 'width:180px;flex:none' }, h('option', { value: '' }, 'All projects'),
      S.projects.map(function (p) { return h('option', { value: p.name }, p.name); }));
    proj.value = onlyProject || '';
    var provider = h('select', { class: 'inp hist-provider', title: 'Provider' },
      h('option', { value: '' }, 'All activity'), h('option', { value: 'chats' }, 'All chats'),
      h('option', { value: 'claude' }, 'Claude'), h('option', { value: 'codex' }, 'Codex · computer'), h('option', { value: 'codex-server' }, 'Codex · server'));
    provider.value = agent || 'chats';
    var model = h('select', { class: 'inp hist-model', title: 'Model' }, h('option', { value: '' }, 'All models'));
    var date = h('input', { type: 'date', class: 'inp hist-date', title: 'Date' });
    var group = h('select', { class: 'inp hist-group', title: 'Group by' }, ['Date', 'Project', 'Model'].map(function (n) { return h('option', { value: n }, 'By ' + n.toLowerCase()); }));
    var filters = h('div', { class: 'hist-filters' }, provider, model, date, group);
    [provider, model, date, group].forEach(function (el) { el.addEventListener('change', render); });
    function chatKind(it) { return /^(prompt|chat|claude-tui)$/.test(it.kind) ? it.agent || 'claude' : ''; }
    function localDate(t) { var d = new Date(t * 1000); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
    var items = [];
    var titles = {};          // conversation id -> the title Claude gave it (as in Claude sessions)
    function render() {
      var text = q.value.trim().toLowerCase();
      var shown = items.filter(function (it) {
        var kind = chatKind(it);
        return (!provider.value || (provider.value === 'chats' ? !!kind : kind === provider.value)) &&
          (!model.value || it.model === model.value) && (!date.value || localDate(it.t) === date.value) &&
          (!proj.value || it.project === proj.value) &&
          (!text || (kind + ' ' + (it.model || '') + ' ' + it.text + ' ' + it.project + ' ' + (it.cmd || '') + ' ' + (it.repo || '') + ' ' + ((chatKind(it) === 'claude' && titles[it.session]) || it.title || '')).toLowerCase().indexOf(text) >= 0);
      });
      inChats.classList.toggle('hidden', !!(!/^(|chats|claude|codex|codex-server)$/.test(provider.value) || model.value || date.value));
      clearBtn.disabled = !shown.length;
      if (!shown.length) { list.replaceChildren(h('div', { class: 'muted', style: 'padding:10px' }, items.length ? 'Nothing matches' : 'Nothing yet — what you do from now on shows up here.')); return []; }
      var out = [], lastDay = '';
      function heading(it) { return group.value === 'Project' ? it.project || 'Home' : group.value === 'Model' ? it.model || chatKind(it) || 'Other' : dayLabel(it.t); }
      if (group.value && group.value !== 'Date') shown.sort(function (a, b) { return heading(a).localeCompare(heading(b)); });
      shown.slice(0, 400).forEach(function (it) {
        var day = heading(it);
        if (day !== lastDay) { out.push(h('div', { class: 'hday' }, day)); lastDay = day; }
        var k = it.agent ? ['', /^codex/.test(it.agent) ? 'Codex' : it.agent] : HIST_KIND[it.kind] || ['•', it.kind];
        var ok = it.kind !== 'run-exit' ? null : it.code === 0;
        var detail = it.kind === 'run-exit' ? (ok ? 'ok' : 'exit ' + it.code) + ' · ' + (it.seconds < 60 ? it.seconds + 's' : Math.round(it.seconds / 60) + 'm')
          : it.kind === 'run' ? it.cmd : it.repo ? it.repo : it.images ? it.images + ' image(s)' : '';
        var acts = historyActions(chatKind(it) === 'claude' && it.session && titles[it.session] ? Object.assign({}, it, { title: titles[it.session] }) : it);
        var c = it.project ? projectColor(it.project) : '';
        var ttl = (chatKind(it) === 'claude' && it.session && titles[it.session]) || it.title;
        var said = it.kind === 'prompt' ? it.text : '';            // what you wrote, after the title
        out.push(h('div', { class: 'hrow' + (ok === false ? ' fail' : '') },
          h('span', { class: 'htime mono' }, new Date(it.t * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })),
          h('span', { class: 'hk', title: k[1] }, k[0]),
          it.project ? h('span', { class: 'hproj mono', style: 'color:' + c }, it.project) : h('span', { class: 'hproj muted' }, 'home'),
          histFrom(it),
          chatKind(it) ? h('span', { class: 'hist-ai', title: chatKind(it) }, actionIcon(providerIcon(chatKind(it))), it.model || '') : null,
          ttl ? h('span', { class: 'htext titled', title: ttl + (said ? '\n' + said : '') },
            h('span', { class: 'httl', dir: 'auto' }, ttl), said ? h('span', { class: 'hsaid', dir: 'auto' }, said) : null)
            : h('span', { class: 'htext', dir: 'auto', title: it.text }, (it.kind.indexOf('git-') === 0 ? k[1] + (it.text ? ': ' : '') : '') + (it.text || k[1])),
          detail ? h('span', { class: 'hdetail mono', title: detail }, detail) : null,
          acts.map(function (a) { return h('button', { class: 'btn sm', title: a.title || '', onclick: function () { md.close(); a.fn(); } }, a.label); }),
          isHere(it) ? h('button', { class: 'btn sm hdel', title: it.session ? 'Remove this conversation from History (Claude keeps it)' : 'Remove from History',
            onclick: function () { removeRows(it.session ? { session: it.session } : { ids: [it.id] }); } }, '×')
            : h('span', { class: 'btn sm hdel', style: 'visibility:hidden' }, '×')));
      });
      list.replaceChildren.apply(list, out);
      return shown;
    }
    // remove from the list only; the Claude conversations themselves are not deleted
    function removeRows(body) {
      api('POST', 'activity-delete', body).then(function () {
        items = items.filter(function (it) {
          if (!isHere(it)) return true;               // another device's rows: removed only there
          return body.clear ? (body.project && it.project !== body.project)
            : body.session ? it.session !== body.session : body.ids.indexOf(it.id) < 0;
        });
        render();
      }).catch(fail);
    }
    var clearBtn = h('button', { class: 'btn danger', style: 'flex:none', title: 'Remove the entries shown from History', onclick: function () {
      var text = q.value.trim(), shown = render();
      shown = shown.filter(isHere);
      if (!shown.length) { toast('Only what was done on this ' + (S.web ? 'web' : 'computer') + ' can be cleared here', 'warn'); return; }
      var filtered = text || provider.value || model.value || date.value;
      var what = filtered ? shown.length + ' matching entr' + (shown.length === 1 ? 'y' : 'ies') : proj.value ? 'all of “' + proj.value + '”' : 'everything';
      confirmDlg('Clear ' + what + ' done here from History? Other computers keep theirs; Claude conversations are kept.', 'Clear', true).then(function (ok) {
        if (ok) removeRows(filtered ? { ids: shown.flatMap(function (it) { return it.localIds || [it.id]; }) } : { clear: true, project: proj.value });
      });
    } }, 'Clear');
    q.addEventListener('input', render);
    proj.addEventListener('change', render);
    // the text inside every Claude conversation on the server (not only this list)
    function searchChats() {
      if (inChats.classList.contains('hidden')) return render();
      var text = q.value.trim();
      if (text.length < 2) { toast('Type at least 2 letters', 'warn'); q.focus(); return; }
      list.replaceChildren(h('div', { class: 'muted' }, 'Searching conversations…'));
      var agentFilter = provider.value, projectFilter = proj.value;
      var errors = [];
      function failed(e) { errors.push(e.message); return {}; }
      var claude = /^codex/.test(agentFilter) || !serverReady() ? Promise.resolve({}) :
        api('GET', 'chat-search?q=' + encodeURIComponent(text) + (projectFilter ? '&project=' + encodeURIComponent(projectFilter) : '')).catch(failed);
      var codex = agentFilter === 'claude' ? Promise.resolve({}) : api('POST', 'codex-sessions', {
        project: projectFilter || undefined, q: text, agent: /^codex/.test(agentFilter) ? agentFilter : ''
      }).catch(failed);
      Promise.all([claude, codex]).then(function (results) {
        if (q.value.trim() !== text || provider.value !== agentFilter || proj.value !== projectFilter) return;
        var hits = (results[0].hits || []).concat((results[1].sessions || []).map(function (c) {
          return Object.assign({}, c, { project: c.proj, snippet: c.snippet || c.title });
        })).sort(function (a, b) { return b.mtime - a.mtime; });
        errors.concat(results[1].errors || []).forEach(function (err) { toast(err, 'warn'); });
        list.replaceChildren.apply(list, [h('div', { class: 'muted hs-head' }, hits.length ? 'Inside chats — ' + hits.length + (hits.length >= 40 ? '+' : '') + ' conversation' + (hits.length === 1 ? '' : 's') + ', newest first'
          : 'Not found inside any chat.')].concat(hits.map(function (x) {
          var low = x.snippet.toLowerCase(), i = low.indexOf(text.toLowerCase());
          var snip = i < 0 ? [x.snippet] : [x.snippet.slice(0, i), h('mark', null, x.snippet.slice(i, i + text.length)), x.snippet.slice(i + text.length)];
          return h('div', { class: 'hrow hs-hit' + (x.project || x.agent ? '' : ' off'), title: x.project || x.agent ? 'Open this conversation' : 'Its project is not in your list',
            onclick: function () {
              if (!x.project && !x.agent) return;
              md.close();
              if (x.active) return watchSession({ sessionId: x.id, project: x.project, name: x.title, owner: x.source, agent: x.agent });
              openSession({ kind: 'chat', project: x.project, resume: x.id, agent: x.agent, title: x.title || undefined });
            } },
            h('div', { class: 'hs-top' }, h('b', { dir: 'auto' }, x.title || x.id.slice(0, 8)), h('span', { class: 'muted' }, ' · ' + (x.project || x.dir || 'Home') + ' · ' + ago(new Date(x.mtime * 1000).toISOString()) + ' ago')),
            h('div', { class: 'hs-snip', dir: 'auto' }, h('span', { class: 'muted' }, x.who === 'user' ? 'you: ' : x.agent ? 'Codex: ' : 'Claude: '), snip));
        })));
      }).catch(function (e) { list.replaceChildren(h('div', { class: 'muted' }, e.message)); });
    }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (q.value.trim().length >= 2) searchChats(); else render(); } });
    var inChats = h('button', { class: 'btn', style: 'flex:none', title: 'Search Claude and Codex messages', onclick: searchChats }, 'Search in chats');
    if (agent && !/^(chats|claude|codex|codex-server)$/.test(agent)) inChats.classList.add('hidden');
    var md = openModal({ title: 'History', size: 'wide', body: [h('div', { class: 'row', style: 'flex:none' }, q, inChats, proj, clearBtn), filters, list] });
    api('GET', 'activity?all=1&limit=2000').then(function (d) { items = d.items || [];
      Array.from(new Set(items.map(function (it) { return it.model; }).filter(Boolean))).sort().forEach(function (m) { model.append(h('option', { value: m }, m)); });
      Array.from(new Set(items.map(chatKind).filter(Boolean))).forEach(function (k) {
        if (!['claude', 'codex', 'codex-server'].includes(k)) provider.append(h('option', { value: k }, k));
      });
      if (agent) provider.value = agent;
      render(); loadTitles(); })
      .catch(function (e) { list.replaceChildren(h('div', { class: 'muted' }, e.message)); });
    // the titles come from the server, one list per project that has conversations here
    function loadTitles() {
      var names = [];
      items.forEach(function (it) {
        if (chatKind(it) === 'claude' && it.session && names.indexOf(it.project || '') < 0 &&
            (!it.project || hasRemote(project(it.project) || {}))) names.push(it.project || '');
      });
      names.slice(0, 15).forEach(function (n) {
        api('GET', 'claude-sessions/' + encodeURIComponent(n)).then(function (r) {
          var any = false;
          (r.sessions || []).forEach(function (c) { if (c.title && titles[c.id] !== c.title) { titles[c.id] = c.title; any = true; } });
          if (any && list.isConnected !== false) render();
        }).catch(function () { /* no titles: the prompts stay */ });
      });
    }
  }

  // ------------------------------------------------------------------ git badges
  // changes (yellow) · ↑ commits to push · ↓ commits to pull · ! conflicts
  function gitBadges(name, compact) {
    var g = S.git[name];
    if (!g || !g.repos) return null;
    var out = [];
    if (g.conflicts) out.push(h('span', { class: 'gb conflict', title: plural(g.conflicts, 'conflict') }, '!' + g.conflicts));
    if (g.changes) out.push(h('span', { class: 'gb changes', title: plural(g.changes, 'changed file') + ' — commit them' }, String(g.changes)));
    if (g.ahead) out.push(h('span', { class: 'gb ahead', title: plural(g.ahead, 'commit') + ' to push' }, '↑' + g.ahead));
    if (g.behind) out.push(h('span', { class: 'gb behind', title: plural(g.behind, 'commit') + ' to pull' }, '↓' + g.behind));
    if (compact && out.length) {
      return h('span', { class: 'gbs', title: out.map(function (badge) { return badge.getAttribute('title'); }).join(' · ') },
        h('span', { class: out[0].className }, out[0].textContent));
    }
    if (!out.length) return compact ? null : h('span', { class: 'gb clean', title: 'Nothing to commit, push or pull' }, '✓');
    return h('span', { class: 'gbs' }, out);
  }

  // A computer's own server copy (folder@computer): the other computers keep theirs, git push / pull carries changes
  function ownCopyDialog(p, on) {
    confirmDlg(on ? '“' + p.name + '” is synced on several computers in one server folder, so each one gets the other’s changes at once. '
      + 'Give this computer its own server copy (' + p.remote.replace(/\/+$/, '') + '@…)? Changes then go across only when you push and pull.'
      : 'Sync “' + p.name + '” with the shared server folder ' + p.copyOf + ' again? Both must have nothing uncommitted and be on the same commits. Your copy stays on the server.',
    on ? 'Own copy' : 'Back to shared').then(function (ok) {
      if (!ok) return;
      toast(p.name + ': switching the server folder…', 'ok');
      api('POST', 'own-copy/' + encodeURIComponent(p.name), { on: on }).then(function (d) {
        toast(p.name + (on ? ': own copy ' : ': shared folder ') + d.remote + (d.left ? ' (the copy stays at ' + d.left + ')' : ''), 'ok', { timeout: 7000 });
        refreshProjects();
      }).catch(fail);
    });
  }
  function pushedNotice(old, now) {
    if (!old || (S.settings && S.settings.copyPull || 'notify') !== 'notify') return;
    Object.keys(now).forEach(function (k) {
      var a = old[k], b = now[k], p = (S.projects || []).filter(function (x) { return x.name === k; })[0];
      if (!a || !b || !p || !(b.behind > (a.behind || 0)) || !(p.copyOf || (p.pcs || []).length > 1)) return;
      toast(k + ': ' + plural(b.behind, 'new commit') + ' pushed — click to Pull', 'ok', { sticky: true, onclick: function () { gitDialog(p); } });
    });
  }

  function refreshGit(name) {
    return api('GET', 'git-summary' + (name ? '?project=' + encodeURIComponent(name) + '&force=1' : '')).then(function (d) {
      pushedNotice(S.git, d.summary);
      var key = JSON.stringify(Object.keys(d.summary).map(function (k) { var g = d.summary[k]; return [k, g.changes, g.ahead, g.behind, g.conflicts, g.repos, g.branch, g.branches]; }));
      S.git = d.summary;
      if (key !== S.gitKey) { S.gitKey = key; renderProjects(); }
    }).catch(function () {});
  }

  // ------------------------------------------------------------------ git panel
  var GIT_LABEL = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', '?': 'new' };

  function gitCode(f) {
    if (f.conflict) return 'U';
    if (f.untracked) return '?';
    var c = f.x !== ' ' ? f.x : f.y;
    return c === '?' ? '?' : c;
  }

  function diffEl(text) {
    var pre = h('div', { class: 'gdiff' });
    String(text || '').split('\n').forEach(function (l) {
      var cls = /^(\+\+\+|---|diff |index |new file|deleted file|similarity|rename )/.test(l) ? 'meta'
        : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l.slice(0, 2) === '@@' ? 'hunk' : '';
      pre.append(h('div', { class: 'gl ' + cls }, l || ' '));
    });
    return pre;
  }

  // Split a file with <<<<<<< / ||||||| / ======= / >>>>>>> markers into text and conflict blocks.
  function parseConflicts(text) {
    var segs = [], cur = null, plain = [], part = '';
    String(text).split('\n').forEach(function (l) {
      var m = /^(<{7}|\|{7}|={7}|>{7})(?: (.*?))?\r?$/.exec(l);
      if (!cur && m && m[1][0] === '<') {
        if (plain.length) segs.push({ lines: plain });
        plain = [];
        cur = { conflict: true, ours: [], base: null, theirs: [], oursLabel: m[2] || '', choice: null, edit: null, raw: [l] };
        part = 'ours';
        return;
      }
      if (cur) cur.raw.push(l);
      if (cur && m && m[1][0] === '|' && part === 'ours') { cur.base = []; cur.baseLabel = m[2] || ''; part = 'base'; }
      else if (cur && m && m[1][0] === '=' && part !== 'theirs' && !m[2]) part = 'theirs';
      else if (cur && m && m[1][0] === '>' && part === 'theirs') { cur.theirsLabel = m[2] || ''; segs.push(cur); cur = null; }
      else if (cur) cur[part].push(l);
      else plain.push(l);
    });
    if (cur) {                                  // markers never closed: keep the text as it was
      plain = cur.raw;
    }
    if (plain.length || !segs.length) segs.push({ lines: plain });
    return segs;
  }

  function conflictResult(b) {
    return b.choice === 'ours' ? b.ours : b.choice === 'theirs' ? b.theirs : b.choice === 'both' ? b.ours.concat(b.theirs)
      : b.choice === 'edit' ? (b.text === '' ? [] : String(b.text).split('\n')) : [];
  }

  function mergeText(segs) {
    var out = [];
    segs.forEach(function (s) { out = out.concat(s.conflict ? conflictResult(s) : s.lines); });
    return out.join('\n');
  }

  function agoShort(t) {
    if (!t) return '';
    var s = Date.now() / 1000 - t;
    return s < 3600 ? Math.max(1, Math.round(s / 60)) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : s < 86400 * 60 ? Math.round(s / 86400) + 'd'
      : new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // ------------------------------------------------------------------ branches
  function branchLabel(p) {
    var g = S.git[p.name];
    if (!g || !g.repos) return null;
    var text = g.branch ? g.branch : g.branches > 1 ? g.branches + ' branches' : '';
    if (!text) return null;
    return h('span', { class: 'pbranch', title: g.branch ? 'Git branch: ' + g.branch + ' — click to switch' : 'The repositories are on different branches — click',
      onclick: function (e) {
        e.stopPropagation();
        if (g.repo !== null && g.repo !== undefined) branchPicker(p, g.repo, g.where, function () {});
        else gitDialog(p);
      } }, ' ⎇ ' + text);
  }

  // Switch branch: local branches, branches only on the remote (GitHub…), or a new one.
  function branchPicker(p, repo, where, done) {
    var data = null, busy = false;
    var filter = h('input', { class: 'inp', placeholder: 'Find or create a branch', dir: 'auto', spellcheck: 'false', autofocus: true, 'data-voice-to-text': 'off' });
    var list = h('div', { class: 'blist' }, h('div', { class: 'muted' }, 'Loading branches…'));
    var path = 'git/' + encodeURIComponent(p.name) + '/';
    var md = openModal({ title: 'Branch — ' + p.name + (repo ? ' / ' + repo : ''), size: 'sm', body: [filter, list],
      onclose: function () { if (!busy) done(null); } });
    var ago = agoShort;
    function go(body, label) {
      if (busy) return;
      busy = true;
      list.replaceChildren(h('div', { class: 'muted' }, 'Switching to ' + label + '…'));
      api('POST', path + 'switch', Object.assign({ repo: repo, where: where }, body)).then(function (d) {
        busy = false;
        toast(p.name + ': on ' + (d.status.branch || label), 'ok');
        window.dispatchEvent(new CustomEvent('sw-git-changed', { detail: p.name }));
        refreshGit(p.name);
        md.close();
        done(d.status);
      }).catch(function (e) {
        busy = false;
        if (e.status === 409 && !body.stash) {
          confirmDlg(e.message + ' Put them aside (git stash) and switch to “' + label + '”? You can get them back later with git stash pop.', 'Stash and switch').then(function (ok) {
            if (ok) go(Object.assign({}, body, { stash: true }), label); else render();
          });
          return;
        }
        fail(e);
        render();
      });
    }
    function row(name, sub, cls, onclick) {
      return h('button', { class: 'brow' + (cls ? ' ' + cls : ''), title: name, onclick: onclick },
        h('span', { class: 'bname mono', dir: 'auto' }, name), h('span', { class: 'bsub muted', dir: 'auto' }, sub));
    }
    function render() {
      if (!data) return;
      var q = filter.value.trim(), ql = q.toLowerCase();
      var match = function (b) { return !ql || b.name.toLowerCase().indexOf(ql) >= 0; };
      var rows = [];
      var loc = data.local.filter(match), rem = data.remote.filter(function (b) { return !b.local && match(b); });
      if (loc.length) rows.push(h('div', { class: 'bhead' }, 'Branches'));
      loc.forEach(function (b) {
        var cur = b.name === data.current;
        rows.push(row((cur ? '✓ ' : '') + b.name, [ago(b.date), b.subject].filter(Boolean).join(' · '), cur ? 'cur' : '',
          function () { if (cur) md.close(); else go({ branch: b.name }, b.name); }));
      });
      if (rem.length) rows.push(h('div', { class: 'bhead' }, 'Only on the remote'));
      rem.forEach(function (b) {
        rows.push(row(b.name, [ago(b.date), b.subject].filter(Boolean).join(' · '), '', function () { go({ branch: b.name, track: true }, b.name.split('/').slice(1).join('/')); }));
      });
      var exists = data.local.some(function (b) { return b.name === q; });
      if (q && !exists) rows.push(row('+ Create branch “' + q + '”', 'from ' + (data.current || 'here') + ', and switch to it', 'create',
        function () { go({ branch: q, create: true }, q); }));
      if (!rows.length) rows.push(h('div', { class: 'muted' }, 'No branch matches.'));
      list.replaceChildren.apply(list, rows);
    }
    filter.addEventListener('input', render);
    filter.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var first = list.querySelector('.brow');
      if (first) first.click();
    });
    api('GET', path + 'branches?repo=' + encodeURIComponent(repo || '') + '&where=' + encodeURIComponent(where || '')).then(function (d) {
      data = d;
      render();
    }).catch(function (e) { list.replaceChildren(h('div', { class: 'muted' }, e.message)); });
    setTimeout(function () { filter.focus(); }, 40);
  }

  function skillsDialog(p) {
    var skRepos = [], skills = [], installed = [], selRepo = null;
    var repoList = h('div', { class: 'sk-repos' });
    var repoInput = h('input', { class: 'inp', placeholder: 'https://github.com/owner/repo', style: 'flex:1', autofocus: true, 'data-voice-to-text': 'off' });
    var skillList = h('div', { class: 'sk-skills' });
    var instList = h('div', { class: 'sk-inst' });
    var statusEl = h('div', { class: 'sk-status hidden' });

    function setStatus(msg, cls) {
      statusEl.textContent = msg || '';
      statusEl.className = 'sk-status' + (msg ? '' : ' hidden') + (cls ? ' ' + cls : '');
    }

    function renderRepos() {
      repoList.replaceChildren.apply(repoList, skRepos.map(function (r, i) {
        var active = selRepo && selRepo.url === r.url;
        return h('div', { class: 'sk-repo-row' + (active ? ' sel' : ''), onclick: function () { selRepo = r; renderRepos(); loadSkills(r); } },
          h('span', { class: 'sk-repo-name' }, r.name || r.url.replace('https://github.com/', '')),
          h('button', { class: 'icon-btn', title: 'Remove', onclick: function (e) {
            e.stopPropagation();
            skRepos.splice(i, 1);
            if (selRepo && selRepo.url === r.url) { selRepo = null; skills = []; skillList.replaceChildren(); }
            saveRepos(); renderRepos();
          } }, '✕'));
      }));
    }

    function saveRepos() { api('PUT', 'skills/repos', { repos: skRepos }).catch(fail); }

    function loadSkills(repo) {
      setStatus('Loading skills…');
      skillList.replaceChildren();
      var b64 = btoa(unescape(encodeURIComponent(repo.url))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
      api('GET', 'skills/list/' + b64).then(function (d) {
        skills = d.skills || [];
        setStatus('');
        renderSkills();
      }).catch(function (e) { setStatus('Failed: ' + (e.message || 'error'), 'err'); });
    }

    function renderSkills() {
      skillList.replaceChildren.apply(skillList, skills.length
        ? skills.map(function (s) {
          var isInst = installed.indexOf(s.name) >= 0;
          return h('div', { class: 'sk-skill-row' },
            h('span', { class: 'sk-skill-name' }, s.name.replace(/\.md$/, '')),
            isInst
              ? h('button', { class: 'btn sm danger', onclick: function () { uninstallSkill(s.name); } }, 'Uninstall')
              : h('button', { class: 'btn sm', onclick: function () { installSkill(s); } }, 'Install'));
        })
        : [h('div', { class: 'sk-empty' }, 'No .md skills found in this repo')]);
    }

    function loadInstalled() {
      if (!hasRemote(p)) { renderInstalled(); return; }
      api('GET', 'skills/installed/' + encodeURIComponent(p.name)).then(function (d) {
        installed = d.skills || [];
        renderInstalled();
        if (skills.length) renderSkills();
      }).catch(function () {});
    }

    function renderInstalled() {
      instList.replaceChildren.apply(instList, installed.length
        ? installed.map(function (name) {
          return h('div', { class: 'sk-inst-row' },
            h('span', null, name.replace(/\.md$/, '')),
            h('button', { class: 'btn sm danger', onclick: function () { uninstallSkill(name); } }, 'Remove'));
        })
        : [h('div', { class: 'sk-empty' }, hasRemote(p) ? 'No skills installed' : 'Project has no server')]);
    }

    function installSkill(s) {
      if (!hasRemote(p)) { toast('Project has no server', 'err'); return; }
      if (!selRepo) return;
      setStatus('Installing…');
      api('POST', 'skills/install/' + encodeURIComponent(p.name), { name: s.name, repo_url: selRepo.url, path: s.path })
        .then(function () { setStatus('Installed', 'ok'); loadInstalled(); })
        .catch(function (e) { setStatus('Install failed: ' + (e.message || 'error'), 'err'); });
    }

    function uninstallSkill(name) {
      api('DELETE', 'skills/installed/' + encodeURIComponent(p.name) + '/' + encodeURIComponent(name))
        .then(function () { loadInstalled(); if (skills.length) renderSkills(); })
        .catch(fail);
    }

    api('GET', 'skills/repos').then(function (d) {
      skRepos = d.repos || [];
      renderRepos();
    }).catch(fail);
    loadInstalled();

    var body = h('div', { class: 'sk-body' },
      h('div', { class: 'sk-left' },
        h('div', { class: 'sk-section-head' }, 'Repositories'),
        h('div', { class: 'sk-add-row' }, repoInput,
          h('button', { class: 'btn sm', onclick: function () {
            var url = repoInput.value.trim();
            if (!url) return;
            if (!/^https?:\/\/github\.com\//.test(url)) { toast('Enter a GitHub repo URL', 'err'); return; }
            var name = url.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
            skRepos.push({ url: url, name: name });
            saveRepos(); renderRepos(); repoInput.value = '';
            selRepo = skRepos[skRepos.length - 1]; renderRepos(); loadSkills(selRepo);
          } }, 'Add')),
        repoList,
        h('div', { class: 'sk-section-head', style: 'margin-top:12px' }, 'Installed in ' + p.name),
        instList),
      h('div', { class: 'sk-right' },
        h('div', { class: 'sk-section-head', id: 'sk-right-head' }, 'Select a repository →'),
        statusEl,
        skillList));

    openModal({ title: 'Skills — ' + p.name, size: 'wide', body: body });
  }

  // What a repository needs, in one place: the rail, the header and the sidebar all speak the same words.
  // cls: ok | push | pull | both | local | err ; act: the one button that fixes it (pull / push / sync)
  function gitState(st) {
    if (!st || !st.repo) return { cls: 'none', text: st && st.error ? st.error : 'Not a git repository', short: '' };
    var up = st.upstream, a = st.ahead || 0, b = st.behind || 0;
    var r = !up ? { cls: 'local', text: 'Branch not on the remote yet', short: 'not published', act: { a: 'push', label: 'Publish branch' } }
      : a && b ? { cls: 'both', text: '↓' + b + ' to pull · ↑' + a + ' to push', short: '', act: { a: 'sync', label: 'Pull & push' } }
      : b ? { cls: 'pull', text: '↓' + b + ' to pull — ' + plural(b, 'new commit') + ' on ' + up, short: '', act: { a: 'pull', label: 'Pull ↓' + b } }
      : a ? { cls: 'push', text: '↑' + a + ' to push — ' + plural(a, 'commit') + ' not on ' + up + ' yet', short: '', act: { a: 'push', label: 'Push ↑' + a } }
      : { cls: 'ok', text: 'Up to date with ' + up, short: '' };
    if (st.conflicts) { r.cls = 'err'; r.act = null; }
    return r;
  }

  function gitPills(st) {
    if (!st || !st.repo) return [h('span', { class: 'gpill none' }, '—')];
    var out = [], n = (st.files || []).length;
    if (st.conflicts) out.push(h('span', { class: 'gb conflict', title: plural(st.conflicts, 'conflict') }, '!' + st.conflicts));
    if (n) out.push(h('span', { class: 'gb changes', title: plural(n, 'file') + ' not committed' }, String(n)));
    if (st.ahead) out.push(h('span', { class: 'gb ahead', title: plural(st.ahead, 'commit') + ' to push' }, '↑' + st.ahead));
    if (st.behind) out.push(h('span', { class: 'gb behind', title: plural(st.behind, 'commit') + ' to pull' }, '↓' + st.behind));
    if (!st.upstream) out.push(h('span', { class: 'gpill local', title: 'This branch is not on the remote yet — Publish branch sends it' }, 'local'));
    if (!out.length) out.push(h('span', { class: 'gpill ok', title: 'Nothing to commit, push or pull' }, '✓'));
    return out;
  }

  function gitDialog(p) {
    var st = null, picked = new Set(), current = null, busy = false;
    var repos = [], repo = '', where = null, stats = {}, railBusy = {};
    var NAME = function (r) { return r ? r.split('/').pop() : p.name; };
    function qs() { return '?repo=' + encodeURIComponent(repo) + '&where=' + encodeURIComponent(where || ''); }
    function gpost(a, body, r) {
      return api('POST', 'git/' + encodeURIComponent(p.name) + '/' + a, Object.assign({ repo: r === undefined ? repo : r, where: where }, body || {}));
    }
    var empty = function (t) { return h('div', { class: 'gempty-note muted' }, t); };

    // ---- left rail: every repository with what it needs (only when there are several)
    var railList = h('div', { class: 'grail-list' });
    var railFoot = h('div', { class: 'grail-foot' });
    var fetchAllBtn = h('button', { class: 'icon-btn gfetch-all', title: 'Fetch all — ask every remote for new commits', onclick: function () { runAll('fetch'); } }, '⟳');
    var rail = h('div', { class: 'grail hidden' },
      h('div', { class: 'grail-head' }, h('span', { class: 'grail-title' }, 'Repositories'), h('span', { class: 'grail-n' }), fetchAllBtn),
      railList, railFoot);
    function pick(r) {
      if (r === repo || busy) return;
      repo = r; current = null; st = null; histData = null; histSel = ''; clearErr();
      diff.replaceChildren(empty('Select a file to see its changes.'));
      renderRail();
      if (stats[r] && stats[r].repo) apply(stats[r]);
      load();
    }
    function renderRail() {
      rail.classList.toggle('hidden', repos.length < 2);
      if (repos.length < 2) return;
      rail.querySelector('.grail-n').textContent = String(repos.length);
      railList.replaceChildren.apply(railList, repos.map(function (r) {
        var s = stats[r], gs = gitState(s);
        return h('button', { class: 'grepo s-' + gs.cls + (r === repo ? ' on' : '') + (railBusy[r] ? ' busy' : ''), title: (r || p.name) + '\n' + gs.text, onclick: function () { pick(r); } },
          h('span', { class: 'gdot' }),
          h('span', { class: 'grepo-main' },
            h('span', { class: 'grepo-name' }, NAME(r)),
            h('span', { class: 'grepo-br mono' }, s && s.repo ? '⎇ ' + (s.branch || '(no branch)') : railBusy[r] ? '…' : '')),
          h('span', { class: 'grepo-pills' }, railBusy[r] ? h('span', { class: 'spin' }) : gitPills(s)));
      }));
      var pulls = repos.filter(function (r) { var s = stats[r]; return s && s.repo && s.upstream && s.behind && !s.conflicts; });
      var pushes = repos.filter(function (r) { var s = stats[r]; return s && s.repo && s.ahead && s.upstream && !s.conflicts; });
      var anyBusy = Object.keys(railBusy).some(function (k) { return railBusy[k]; });
      railFoot.replaceChildren.apply(railFoot, [
        pulls.length ? h('button', { class: 'btn sm gall-pull', disabled: busy || anyBusy, title: pulls.map(NAME).join('\n'), onclick: function () { runAll('pull', pulls); } }, '↓ Pull ' + plural(pulls.length, 'repo')) : null,
        pushes.length ? h('button', { class: 'btn sm gall-push', disabled: busy || anyBusy, title: pushes.map(NAME).join('\n'), onclick: function () { runAll('push', pushes); } }, '↑ Push ' + plural(pushes.length, 'repo')) : null
      ].filter(Boolean));
      railFoot.classList.toggle('hidden', !pulls.length && !pushes.length);
      fetchAllBtn.disabled = busy || anyBusy;
    }
    // fetch: all at once; pull/push: one after another, so each error is clear
    function runAll(a, list) {
      list = list || repos.slice();
      var errs = [], done = 0, stuck = [];
      list.forEach(function (r) { railBusy[r] = true; });
      renderRail();
      function one(r) {
        return gpost(a, null, r).then(function (d) {
          stats[r] = d.status; done++;
          if (d.output === 'conflicts') { errs.push(NAME(r) + ': conflicts — resolve them here'); stuck.push(r); }
        }).catch(function (e) { errs.push(NAME(r) + ': ' + e.message); }).then(function () {
          railBusy[r] = false;
          if (r === repo && stats[r]) apply(stats[r]); else renderRail();
        });
      }
      var run = a === 'fetch' ? Promise.all(list.map(one))
        : list.reduce(function (pr, r) { return pr.then(function () { return one(r); }); }, Promise.resolve());
      run.then(function () {
        refreshGit(p.name);
        var verb = a === 'push' ? 'Pushed' : a === 'pull' ? 'Pulled' : 'Fetched';
        if (errs.length) toast(verb + ' ' + done + ' of ' + list.length + '\n' + errs.join('\n'), 'err', { timeout: 12000 });
        else toast(verb + ' ' + plural(done, 'repo'), 'ok');
        // go to the first conflict, unless one is being resolved already (its picks are not saved yet)
        var open = st && st.repo && st.files.find(function (f) { return f.path === current; });
        if (!stuck.length || busy || (open && open.conflict)) return;
        if (stuck.indexOf(repo) < 0) pick(stuck[0]);
        openConflict();
      });
    }

    // ---- header card: branch, what this repository needs, the one button that does it
    var head = h('div', { class: 'ghead' }, h('span', { class: 'muted' }, 'Looking for repositories…'));
    var banner = h('div', { class: 'gbanner hidden' });
    var list = h('div', { class: 'glist' });
    var diff = h('div', { class: 'gright' }, empty('Select a file to see its changes.'));
    var msg = h('textarea', { class: 'inp', rows: 1, dir: 'auto', placeholder: 'Commit message' });
    var commitBtn = h('button', { class: 'btn primary gcommit-btn', onclick: commit }, 'Commit');
    // commit sits right under the branch card; git's own error stays here until dismissed
    var cbox = h('div', { class: 'gcbox' }, msg, commitBtn);
    var errBox = h('div', { class: 'gerror hidden' });
    function showErr(e, retry) {
      if (e && e.offline) return;
      var text = e && e.message ? e.message : String(e);
      var behind = /rejected|fetch first|non-fast-forward|integrate the remote|pull first/i.test(text);
      errBox.replaceChildren(
        h('div', { class: 'gerror-top' }, h('b', null, retry ? retry + ' failed' : 'Git error'), h('span', { class: 'grow' }),
          h('button', { class: 'gerror-x', title: 'Dismiss', onclick: clearErr }, '×')),
        behind ? h('div', { class: 'gerror-hint' }, 'The remote has commits you do not have. Pull first, then push. ',
          h('button', { class: 'btn sm primary', onclick: function () { action('sync'); } }, 'Pull & push')) : null,
        h('pre', { class: 'gerror-msg mono' }, text));
      errBox.classList.remove('hidden');
    }
    function clearErr() { errBox.classList.add('hidden'); errBox.replaceChildren(); }
    var discardBtn = h('button', { class: 'btn sm danger gdiscard', disabled: true, title: 'Discard selected changes (cannot be undone)', onclick: function () {
      var sel = st ? st.files.filter(function (f) { return picked.has(f.path); }) : [];
      if (sel.length) discard(sel);
    } }, 'Discard…');
    var allBox = h('input', { type: 'checkbox', checked: true, title: 'Select all', onchange: function () {
      picked = allBox.checked ? new Set(st.files.map(function (f) { return f.path; })) : new Set();
      renderList();
    } });
    msg.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit(); } });

    // left side: the changes, or the history of the branch (what is pushed, what is not)
    var view = 'changes', histData = null, histSel = '';
    var changesTab = h('button', { class: 'gtab on', onclick: function () { showView('changes'); } }, 'Changes');
    var historyTab = h('button', { class: 'gtab', onclick: function () { showView('history'); } }, 'History');
    var gtabs = h('div', { class: 'gtabs-bar' }, changesTab, historyTab);
    var changesHead = h('div', { class: 'gall' }, h('label', null, allBox, 'Select all'), h('span', { class: 'grow' }), discardBtn);
    var hist = h('div', { class: 'glist hidden' });
    function showView(v) {
      view = v;
      changesTab.classList.toggle('on', v === 'changes');
      historyTab.classList.toggle('on', v === 'history');
      changesHead.classList.toggle('hidden', v !== 'changes');
      list.classList.toggle('hidden', v !== 'changes');
      hist.classList.toggle('hidden', v !== 'history');
      if (v === 'history') loadHistory();
    }
    var HSTATE = { push: ['↑', 'Not pushed yet — only on this branch here'], pull: ['↓', 'Not pulled yet — only on the remote'],
      synced: ['✓', 'On both sides'], local: ['•', 'This branch is not on the remote yet — Push publishes it'] };
    function loadHistory() {
      if (!st || !st.repo) return;
      if (!histData) hist.replaceChildren(empty('Loading history…'));
      api('GET', 'git/' + encodeURIComponent(p.name) + '/log' + qs()).then(function (d) {
        histData = d;
        renderHistory();
      }).catch(function (e) { hist.replaceChildren(empty(e.message)); });
    }
    function renderHistory() {
      var d = histData;
      if (!d) return;
      var sum = !d.upstream ? h('div', { class: 'hsum local' }, 'Not on the remote yet — Publish branch sends it.')
        : d.ahead || d.behind ? h('div', { class: 'hsum' + (d.behind ? ' pull' : ' push') },
          [d.ahead ? '↑ ' + plural(d.ahead, 'commit') + ' to push' : '', d.behind ? '↓ ' + plural(d.behind, 'commit') + ' to pull' : ''].filter(Boolean).join(' · '))
          : h('div', { class: 'hsum ok' }, '✓ In sync with ' + d.upstream);
      var rows = d.commits.map(function (c) {
        var mk = HSTATE[c.state] || ['', ''];
        return h('div', { class: 'hrow ' + c.state + (c.hash === histSel ? ' sel' : ''), title: mk[1] + '\n' + c.short + ' · ' + c.author, onclick: function () { showCommit(c); } },
          h('span', { class: 'hm ' + c.state }, mk[0]),
          h('span', { class: 'hbody' },
            h('span', { class: 'hsub', dir: 'auto' }, c.subject),
            h('span', { class: 'hmeta' }, h('span', { class: 'mono' }, c.short), ' · ' + c.author + ' · ' + agoShort(c.date),
              c.refs.filter(function (r) { return r !== 'HEAD'; }).map(function (r) { return h('span', { class: 'href mono' }, r.replace(/^HEAD -> /, '')); }))));
      });
      if (!rows.length) rows.push(empty('No commits yet.'));
      hist.replaceChildren.apply(hist, [sum].concat(rows));
    }
    function showCommit(c) {
      histSel = c.hash;
      renderHistory();
      diff.replaceChildren(empty('Loading…'));
      api('GET', 'git/' + encodeURIComponent(p.name) + '/show' + qs() + '&hash=' + encodeURIComponent(c.hash)).then(function (d) {
        if (histSel !== c.hash) return;
        diff.replaceChildren(h('div', { class: 'gdhead' }, h('span', { dir: 'auto' }, c.subject), h('span', { class: 'mono muted' }, c.short)), diffEl(d.diff));
      }).catch(function (e) { diff.replaceChildren(empty(e.message)); });
    }
    function untrack(files) {
      setBusy(true, 'Untracking');
      gpost('untrack', { files: files.map(function (f) { return f.path; }) }).then(function (d) {
        setBusy(false); apply(d.status);
        toast('Git no longer tracks ' + (files.length === 1 ? files[0].path : plural(files.length, 'file')) + ' — commit to finish (the files stay on disk)', 'ok', { timeout: 7000 });
      }).catch(function (e) { setBusy(false); showErr(e); });
    }

    function discard(files) {
      var label = files.length === 1 ? '"' + files[0].path.split('/').pop() + '"' : files.length + ' files';
      var isDel = files.some(function (f) { return f.untracked; });
      var msg2 = isDel ? 'Delete new file ' + label + ' and discard all changes? This cannot be undone.'
        : 'Discard changes to ' + label + '? The ' + (files.length === 1 ? 'file goes' : 'files go') + ' back to the last commit. This cannot be undone.';
      confirmDlg(msg2, isDel ? 'Delete' : 'Discard', true).then(function (ok) {
        if (!ok) return;
        setBusy(true, 'Discarding');
        gpost('discard', { files: files.map(function (f) { return f.path; }) }).then(function (d) {
          setBusy(false); apply(d.status);
          toast('Discarded ' + label, 'ok');
        }).catch(function (e) { setBusy(false); showErr(e); });
      });
    }

    function abortMerge() {
      confirmDlg('Abort the merge? Every file goes back to how it was before the pull, including conflicts you already resolved.', 'Abort merge', true).then(function (ok) {
        if (!ok) return;
        setBusy(true, 'Aborting merge');
        gpost('merge-abort', {}).then(function (d) { setBusy(false); apply(d.status); toast('Merge aborted', 'ok'); })
          .catch(function (e) { setBusy(false); showErr(e); });
      });
    }

    var md = openModal({
      title: 'Git — ' + pTitle(p), size: 'wide gitdlg', onclose: function () { refreshGit(p.name); },
      body: [h('div', { class: 'gwrap' }, rail,
        h('div', { class: 'gmain' }, head, cbox, errBox, banner, h('div', { class: 'ggrid' }, h('div', { class: 'gleft' }, gtabs, changesHead, list, hist), diff)))]
    });

    var working = '';
    function setBusy(b, what) {
      busy = b;
      working = b && what ? what : '';
      commitBtn.disabled = b || !st || !st.files.length || !picked.size;
      discardBtn.disabled = b || !picked.size;
      if (st && st.repo) renderHead();
      renderRail();
    }

    function renderHead() {
      var gs = gitState(st);
      var n = st.files.length;
      var main = working ? h('span', { class: 'gstate busy' }, h('span', { class: 'spin' }), working + '…')
        : h('span', { class: 'gstate s-' + gs.cls }, gs.cls === 'ok' ? '✓ ' + gs.text : gs.text);
      var fetched = st.fetched ? 'checked ' + agoShort(st.fetched) + ' ago' : 'not checked yet';
      head.className = 'ghead s-' + gs.cls;
      msg.placeholder = 'Message (Ctrl+Enter to commit on "' + (st.branch || 'HEAD') + '")';
      head.replaceChildren(
        h('div', { class: 'grow1' },
          h('button', { class: 'gbranch mono', title: 'Switch branch', disabled: busy, onclick: function () {
            branchPicker(p, repo, where, function (ns) { if (ns) apply(ns); });
          } }, '⎇ ' + (st.branch || '(no branch)') + ' ▾'),
          st.upstream ? h('span', { class: 'muted mono gup' }, '→ ' + st.upstream) : null,
          h('span', { class: 'grow' }),
          h('button', { class: 'btn sm gfetch', disabled: busy, title: 'Ask the remote for new commits (git fetch)\nRuns ' + (st.where === 'local' ? 'on this machine' : 'on the server'), onclick: function () { action('fetch'); } }, '⟳ Fetch'),
          gs.act ? h('button', { class: 'btn sm primary gsync-btn', disabled: busy, onclick: function () { action(gs.act.a); } }, gs.act.label) : null),
        h('div', { class: 'grow2' }, main,
          n ? h('span', { class: 'gwork' }, ' · ' + plural(n, 'file') + ' not committed') : null,
          h('span', { class: 'grow' }),
          h('span', { class: 'gfetched', title: 'Push/pull counts are as of the last fetch' }, fetched)));
      var problems = [];
      if (p.sync && p.sync.git === false) {
        problems.push(h('div', null, 'The .git folder of this project is not synced, so the server and this machine can disagree. ',
          h('button', { class: 'btn sm', onclick: function () { md.close(); gitSyncOn(p); } }, 'Sync .git too')));
      }
      var ign = st.files.filter(function (f) { return f.ignored; });
      if (ign.length) {
        problems.push(h('div', null, plural(ign.length, 'file') + ' named in .gitignore ' + (ign.length === 1 ? 'is' : 'are') +
          ' still tracked by git (committed before), so changes show here anyway. ',
          h('button', { class: 'btn sm', title: ign.map(function (f) { return f.path; }).join('\n'), onclick: function () { untrack(ign); } }, 'Stop tracking ' + (ign.length === 1 ? 'it' : 'them'))));
      }
      if (st.conflicts) {
        var firstC = st.files.find(function (f) { return f.conflict; });
        problems.push(h('div', null, plural(st.conflicts, 'file') + ' with merge conflicts. Resolve each one, then commit here. ',
          h('button', { class: 'btn sm', onclick: function () { showDiff(firstC); } }, 'Resolve'), ' ',
          st.merging ? h('button', { class: 'btn sm', disabled: busy, title: 'Undo the merge: back to how it was before the pull (git merge --abort)', onclick: abortMerge }, 'Abort merge') : null));
      } else if (st.merging) {
        problems.push(h('div', null, 'All conflicts resolved — commit to finish the merge. '));
      }
      banner.replaceChildren.apply(banner, problems);
      banner.classList.toggle('hidden', !problems.length);
      banner.classList.toggle('err', !!st.conflicts);
    }

    function renderList() {
      if (!st.files.length) {
        list.replaceChildren(empty('Nothing to commit — working tree clean.'));
      } else {
        list.replaceChildren.apply(list, st.files.map(function (f) {
          var code = gitCode(f);
          var cb = h('input', { type: 'checkbox', checked: picked.has(f.path), onclick: function (e) { e.stopPropagation(); }, onchange: function () {
            if (cb.checked) picked.add(f.path); else picked.delete(f.path);
            allBox.checked = picked.size === st.files.length;
            commitBtn.textContent = picked.size === st.files.length ? 'Commit' : 'Commit ' + picked.size;
            commitBtn.disabled = busy || !picked.size;
            discardBtn.disabled = busy || !picked.size;
          } });
          var name = f.path.split('/').pop(), dir = f.path.slice(0, f.path.length - name.length);
          return h('div', { class: 'gfile' + (current === f.path ? ' sel' : '') + (f.conflict ? ' conflict' : ''), title: (GIT_LABEL[code] || code) + ': ' + f.path, onclick: function () { showDiff(f); },
            oncontextmenu: function (e) { e.preventDefault(); showMenu(e.clientX, e.clientY, [{ label: (f.untracked ? 'Delete file…' : 'Discard changes…'), action: function () { discard([f]); } }]); } },
            cb, h('span', { class: 'gcode c' + (code === '?' ? 'N' : code) }, code === '?' ? 'N' : code),
            h('span', { class: 'gname' }, name), h('span', { class: 'gdir' }, dir),
            f.ignored ? h('span', { class: 'ftag', title: 'Named in .gitignore, but git tracks it' }, 'ignored') : null);
        }));
      }
      commitBtn.textContent = picked.size === st.files.length ? 'Commit' : 'Commit ' + picked.size;
      commitBtn.disabled = busy || !st.files.length || !picked.size;
    }

    function showDiff(f) {
      current = f.path;
      renderList();
      diff.replaceChildren(empty('Loading…'));
      if (f.conflict) return mergeView(f);
      api('GET', 'git/' + encodeURIComponent(p.name) + '/diff' + qs() + '&path=' + encodeURIComponent(f.path) + '&untracked=' + (f.untracked ? 1 : 0))
        .then(function (d) {
          if (current !== f.path) return;
          diff.replaceChildren(h('div', { class: 'gdhead mono' }, f.path,
            h('button', { class: 'btn sm', title: 'Opens the copy git runs on — ' + (st.where === 'local' ? 'this machine' : 'the server'), onclick: function () { openEditor(p, st.where === 'local' ? 'local' : 'server'); } }, 'Open in VS Code')), diffEl(d.diff || '(no textual changes)'));
        }).catch(function (e) { diff.replaceChildren(empty(e.message)); });
    }

    // open the first conflicted file of this repository for resolving; false when there is none
    function openConflict() {
      var f = st && st.repo && st.files.find(function (x) { return x.conflict; });
      if (!f) return false;
      if (view !== 'changes') showView('changes');
      showDiff(f);
      return true;
    }

    // Resolve a merge conflict here, like VS Code: per conflict take Current / Incoming / Both / edit.
    function mergeView(f) {
      var vsBtn = h('button', { class: 'btn sm', title: 'Opens the copy git runs on — ' + (st.where === 'local' ? 'this machine' : 'the server'), onclick: function () { openEditor(p, st.where === 'local' ? 'local' : 'server'); } }, 'Open in VS Code');
      function takeSide(side) {
        setBusy(true, 'Resolving');
        gpost('resolve', { path: f.path, side: side }).then(function (d) {
          resolved(d.status);
        }).catch(function (e) { setBusy(false); showErr(e); });
      }
      // then the next conflicted file, or this one's result when it was the last
      function resolved(newSt) {
        var here = current === f.path;      // another file was opened meanwhile: leave it alone
        setBusy(false); apply(newSt); toast('Resolved ' + f.path.split('/').pop(), 'ok');
        if (!here || openConflict()) return;
        var nf = st.files.find(function (x) { return x.path === f.path; });
        if (nf) showDiff(nf);
      }
      var sideBtns = function () {
        return [h('button', { class: 'btn sm', disabled: busy, title: 'Keep the whole file as it is on ' + (st.branch || 'HEAD') + ' (git checkout --ours)', onclick: function () { takeSide('ours'); } }, 'Take current file'),
          h('button', { class: 'btn sm', disabled: busy, title: 'Take the whole incoming file (git checkout --theirs)', onclick: function () { takeSide('theirs'); } }, 'Take incoming file')];
      };
      api('GET', 'git/' + encodeURIComponent(p.name) + '/conflict' + qs() + '&path=' + encodeURIComponent(f.path)).then(function (d) {
        if (current !== f.path) return;
        var segs = d.exists && !d.binary && !d.big ? parseConflicts(d.text) : null;
        var blocks = segs ? segs.filter(function (x) { return x.conflict; }) : [];
        if (!blocks.length) {
          var why = !d.exists ? 'The file was deleted on one side.' : d.binary ? 'This is a binary file.' : d.big ? 'The file is too big to show.' : 'No conflict markers left in the file.';
          diff.replaceChildren(h('div', { class: 'gdhead mono' }, f.path, vsBtn),
            h('div', { class: 'gmerge-none' }, h('div', null, why + ' Pick which version to keep:'), h('div', { class: 'gmacts' }, sideBtns())));
          return;
        }
        var head = h('div', { class: 'gdhead mono' }), body = h('div', { class: 'gdiff gmerge' });
        function left() { return blocks.filter(function (b) { return b.choice == null; }).length; }
        function saveIt() {
          setBusy(true, 'Resolving');
          gpost('resolve', { path: f.path, text: mergeText(segs) }).then(function (r) {
            resolved(r.status);
          }).catch(function (e) { setBusy(false); showErr(e); });
        }
        function all(c) { blocks.forEach(function (b) { b.choice = c; b.edit = null; }); render(); }
        function lines(arr, cls) { return arr.map(function (l) { return h('div', { class: 'gl ' + cls }, l.replace(/\r$/, '') || ' '); }); }
        function render() {
          var n = left();
          head.replaceChildren(h('span', null, f.path.split('/').pop(), h('span', { class: 'gmleft' + (n ? '' : ' done') }, n ? ' · ' + plural(n, 'conflict') + ' left' : ' · all picked')),
            h('span', { class: 'gmacts' },
              h('button', { class: 'btn sm', onclick: function () { all('ours'); } }, 'All current'),
              h('button', { class: 'btn sm', onclick: function () { all('theirs'); } }, 'All incoming'),
              h('button', { class: 'btn sm', title: 'Take one whole version of the file instead', onclick: function (e) {
                showMenu(e.clientX, e.clientY, [{ label: 'Take current file (' + (st.branch || 'HEAD') + ')', action: function () { takeSide('ours'); } }, { label: 'Take incoming file', action: function () { takeSide('theirs'); } }, { label: 'Open in VS Code', action: function () { vsBtn.click(); } }]);
              } }, '⋯'),
              h('button', { class: 'btn sm primary gmsave', disabled: busy || n > 0, title: n ? 'Pick a side for every conflict first' : 'Save the file and mark it resolved (git add)', onclick: saveIt }, 'Mark resolved')));
          var out = [];
          segs.forEach(function (sg) {
            if (!sg.conflict) {
              var L = sg.lines;
              if (L.length > 10) {
                out = out.concat(lines(L.slice(0, 4), ''));
                out.push(h('div', { class: 'gl hunk' }, '… ' + (L.length - 8) + ' unchanged lines …'));
                out = out.concat(lines(L.slice(-4), ''));
              } else out = out.concat(lines(L, ''));
              return;
            }
            var b = sg, i = blocks.indexOf(b);
            function pick(c) { b.choice = c; b.edit = null; render(); }
            if (b.choice != null) {
              var tag = { ours: 'current', theirs: 'incoming', both: 'both', edit: 'edited' }[b.choice];
              out.push(h('div', { class: 'gmbar done' }, '✓ Conflict ' + (i + 1) + ': ' + tag + ' ', h('a', { onclick: function () { b.choice = null; render(); } }, 'Undo')));
              out = out.concat(lines(conflictResult(b), 'gmres'));
              return;
            }
            if (b.edit != null) {
              var ta = h('textarea', { class: 'inp mono gmedit', rows: Math.min(20, b.edit.split('\n').length + 1), spellcheck: 'false', 'data-voice-to-text': 'off' });
              ta.value = b.edit;
              out.push(h('div', { class: 'gmbar' }, 'Conflict ' + (i + 1) + ': edit the result ',
                h('a', { onclick: function () { b.text = ta.value; b.choice = 'edit'; b.edit = null; render(); } }, 'Done'), ' | ',
                h('a', { onclick: function () { b.edit = null; render(); } }, 'Cancel')));
              out.push(ta);
              return;
            }
            out.push(h('div', { class: 'gmbar' }, 'Conflict ' + (i + 1) + ': ',
              h('a', { onclick: function () { pick('ours'); } }, 'Accept Current'), ' | ',
              h('a', { onclick: function () { pick('theirs'); } }, 'Accept Incoming'), ' | ',
              h('a', { onclick: function () { pick('both'); } }, 'Accept Both'), ' | ',
              h('a', { onclick: function () { b.edit = b.ours.concat(b.theirs).join('\n'); render(); } }, 'Edit')));
            out.push(h('div', { class: 'gl gmhead ours' }, '<<<<<<< ' + (b.oursLabel || 'HEAD') + ' (Current Change)'));
            out = out.concat(lines(b.ours, 'gmours'));
            if (b.base) { out.push(h('div', { class: 'gl gmhead' }, '||||||| ' + (b.baseLabel || 'base'))); out = out.concat(lines(b.base, 'gmbase')); }
            out.push(h('div', { class: 'gl gmhead' }, '======='));
            out = out.concat(lines(b.theirs, 'gmtheirs'));
            out.push(h('div', { class: 'gl gmhead theirs' }, '>>>>>>> ' + (b.theirsLabel || '') + ' (Incoming Change)'));
          });
          body.replaceChildren.apply(body, out);
        }
        render();
        diff.replaceChildren(head, body);
      }).catch(function (e) { diff.replaceChildren(empty(e.message)); });
    }

    function apply(newSt) {
      var had = st ? new Set(st.files.map(function (f) { return f.path; })) : null;
      st = newSt;
      stats[repo] = st;
      if (!st.repo) {
        head.className = 'ghead';
        head.replaceChildren(h('span', { class: 'muted' }, st.error || 'Not a git repository.'));
        list.replaceChildren(); renderRail(); setBusy(true); return;
      }
      changesTab.textContent = st.files.length ? 'Changes · ' + st.files.length : 'Changes';
      if (view === 'history') loadHistory();
      // keep the user's selection; new files start selected
      var next = new Set();
      st.files.forEach(function (f) { if (!had || !had.has(f.path) || picked.has(f.path)) next.add(f.path); });
      picked = next;
      allBox.checked = picked.size === st.files.length;
      discardBtn.disabled = busy || !picked.size;
      renderHead();
      renderList();
      renderRail();
      if (current && !st.files.some(function (f) { return f.path === current; })) {
        current = null;
        diff.replaceChildren(empty('Select a file to see its changes.'));
      }
    }

    function load() {
      var r = repo;
      return api('GET', 'git/' + encodeURIComponent(p.name) + '/status' + qs()).then(function (d) { if (r === repo) apply(d); })
        .catch(function (e) { head.replaceChildren(h('span', { class: 'muted' }, e.message)); });
    }

    function discover() {
      api('GET', 'git/' + encodeURIComponent(p.name) + '/repos').then(function (d) {
        repos = d.repos || [];
        where = d.where;
        if (!repos.length) {
          head.replaceChildren(h('span', { class: 'muted' }, 'No git repository in this project' + (d.where === 'local' ? ' (on this machine)' : '') + '.'));
          if (d.gitSync === false) {
            banner.replaceChildren(h('div', null, 'The .git folders of this project are not synced to this machine. ',
              h('button', { class: 'btn sm', onclick: function () { md.close(); gitSyncOn(p); } }, 'Sync .git too')));
            banner.classList.remove('hidden');
          }
          setBusy(true);
          return;
        }
        stats = Object.assign({}, d.statuses || {});
        // start with the repository that needs the most attention
        var rank = function (r) { var s = stats[r]; return !s || !s.repo ? 0 : s.conflicts ? 5 : (s.files || []).length ? 4 : s.behind ? 3 : s.ahead ? 2 : !s.upstream ? 1 : 0; };
        repo = repos.slice().sort(function (a, b) { return rank(b) - rank(a); })[0];
        renderRail();
        if (stats[repo]) apply(stats[repo]); else load();
      }).catch(function (e) { head.replaceChildren(h('span', { class: 'muted' }, e.message)); });
    }

    function action(a) {
      if (busy) return;
      var steps = a === 'sync' ? ['pull', 'push'] : [a];
      var WORD = { pull: 'Pulling', push: 'Pushing', fetch: 'Fetching' };
      var r = repo;
      (function next(i) {
        if (i >= steps.length) {
          setBusy(false);
          refreshGit(p.name);
          toast(a === 'sync' ? 'Pulled and pushed' : a === 'push' ? (st && st.upstream ? 'Pushed' : 'Published') : a === 'pull' ? 'Pulled' : 'Fetched', 'ok');
          return;
        }
        if (i === 0) clearErr();
        setBusy(true, WORD[steps[i]]);
        gpost(steps[i], null, r).then(function (d) {
          stats[r] = d.status;
          if (r === repo) { busy = false; working = ''; apply(d.status); }
          if (d.output === 'conflicts') {
            setBusy(false);
            toast('Pull stopped with conflicts — resolve them here, then commit', 'err', { timeout: 9000 });
            if (r === repo) openConflict();
            return;
          }
          next(i + 1);
        }).catch(function (e) { setBusy(false); showErr(e, { pull: 'Pull', push: 'Push', fetch: 'Fetch' }[steps[i]]); });
      })(0);
    }

    function commit() {
      if (busy || !st || !picked.size) return;
      if (!msg.value.trim()) { msg.focus(); toast('Write a commit message', 'warn'); return; }
      var all = picked.size === st.files.length;
      clearErr();
      setBusy(true, 'Committing');
      gpost('commit', { message: msg.value, files: all ? null : Array.from(picked) }).then(function (d) {
        busy = false; working = '';
        msg.value = '';
        apply(d.status);
        setBusy(false);
        toast('Committed' + (st.upstream ? ' — Push ↑' + (st.ahead || 1) + ' sends it' : ' — Publish branch sends it'), 'ok');
      }).catch(function (e) { setBusy(false); showErr(e, 'Commit'); });
    }

    discover();
  }

  // ------------------------------------------------------------------ sidebar
  function projectPins() {
    try {
      var names = JSON.parse(localStorage.getItem('sw-project-pins') || '[]');
      return new Set(Array.isArray(names) ? names : []);
    } catch (_) { return new Set(); }
  }

  function pinProject(name) {
    var pins = projectPins();
    if (pins.has(name)) pins.delete(name); else pins.add(name);
    localStorage.setItem('sw-project-pins', JSON.stringify(Array.from(pins)));
    renderProjects();
    var list = $('#projects')._list;
    var row = Array.from(list.children).find(function (x) { return x.dataset.proj === name; });
    if (row) {
      row.querySelector('.proj-head').scrollIntoView({ block: 'nearest' });
      row.querySelector('.proj-pin').focus({ preventScroll: true });
    }
  }

  function renderProjects() {
    renderFilesBtn();
    var root = $('#projects');
    if (!root) return;
    var f = S.filter.trim().toLowerCase();
    if (!S.projects.length) {
      root.classList.remove('grouped');
      root.replaceChildren(S.web
        ? h('div', { class: 'side-note' }, 'No projects yet. ', h('button', { class: 'add-link', onclick: addManualProject }, '+ add a project'), ' — pick its folder on the server.')
        : h('div', { class: 'side-note' },
        'No projects yet. ', h('button', { class: 'add-link', onclick: addManualProject }, '+ add a project'),
        ' — from the server, from this machine, or a server folder.'));
      return;
    }
    // the strip and the list stay the same elements (the list keeps its scroll on every repaint)
    if (!root._list) {
      root._strip = h('div', { class: 'pg-strip' });
      root._list = h('div', { class: 'pg-list' });
      setupProjDrag(root);
    }
    if (root.firstChild !== root._strip) root.replaceChildren(root._strip, root._list);
    var gs = groupNames();
    var cur = groupTab();
    root.classList.add('grouped');                    // always: All, the groups, + (new group)
    root._strip.replaceChildren.apply(root._strip, groupTabs(gs, cur));
    // a filter searches every project; else the chosen group tab (All = every project)
    var list = S.projects.filter(function (p) {
      if (f) return p.name.toLowerCase().indexOf(f) >= 0 || pTitle(p).toLowerCase().indexOf(f) >= 0 || (p.group || '').toLowerCase().indexOf(f) >= 0;
      return !cur || p.group === cur;
    });
    root._list.style.setProperty('--gc', cur ? groupColor(cur) : 'transparent');
    var tabs = new Map();
    S.tabs.forEach(function (t) {
      var name = t.info.spec.project;
      if (name && !t.gone) tabs.set(name, (tabs.get(name) || 0) + 1);
    });
    var views = {
      all: list,
      tabs: list.filter(function (p) { return tabs.has(p.name); }),
      git: list.filter(function (p) {
        var g = S.git[p.name];
        return g && (g.changes || g.conflicts || g.ahead || g.behind);
      })
    };
    var shown = views[S.projectView];
    function choice(key, label, title) {
      return h('button', { class: 'pv-' + key, title: title, 'aria-pressed': String(S.projectView === key),
        onclick: function () { S.projectView = key; root._list.scrollTop = 0; renderProjects(); } },
        label, h('span', null, String(views[key].length)));
    }
    var tools = h('div', { class: 'project-views' },
      choice('all', 'All', 'All matching projects'), choice('tabs', 'Tabs', 'Projects with open tabs'),
      choice('git', 'Git', 'Changes, conflicts or commits to push or pull'),
      h('button', { class: 'pv-fold', title: 'Collapse all projects', 'aria-label': 'Collapse all projects',
        disabled: !S.open.size, onclick: function () { saveProjectOpen(null); renderProjectToggle(); } }, actionIcon('fold')));
    // Partition only the filtered view. Pins never overwrite the synced project order.
    var pins = projectPins();
    var ordered = shown.filter(function (p) { return pins.has(p.name); })
      .concat(shown.filter(function (p) { return !pins.has(p.name); }));
    var rows = ordered.map(function (p) { return projEl(p, tabs.get(p.name) || 0, pins.has(p.name)); });
    if (!shown.length) rows.push(h('div', { class: 'side-note' }, S.projectView === 'tabs' ? 'No matching projects with tabs.' :
      S.projectView === 'git' ? 'No matching Git changes.' : 'No matching projects.'));
    rows.push(h('button', { class: 'add-link', style: 'margin:6px 2px', onclick: addManualProject }, '+ add project'));
    rows.push(h('button', { class: 'add-link', onclick: workspaceDevices }, 'Computers · Clean up'));
    root._list.replaceChildren.apply(root._list, [tools].concat(rows));
  }

  // Animate explicit toggles only, never status refreshes or search results.
  function renderProjectToggle() {
    var list = $('#projects')._list;
    if (!list.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      renderProjects(); return;
    }
    var previous = new Map();
    list.querySelectorAll('.proj.open').forEach(function (row) {
      previous.set(row.dataset.proj, row.querySelector('.proj-body').getBoundingClientRect().height);
    });
    renderProjects();
    list.querySelectorAll('.proj').forEach(function (row) {
      var name = row.dataset.proj, opening = S.open.has(name);
      if (opening === previous.has(name)) return;
      var body = row.querySelector('.proj-body');
      var height = opening ? body.offsetHeight : previous.get(name);
      var frames = [{ height: '0px', opacity: 0 }, { height: height + 'px', opacity: 1 }];
      body.style.display = 'block';
      body.style.overflow = 'hidden';
      body.inert = !opening;
      var animation = body.animate(opening ? frames : frames.reverse(), { duration: 165, easing: 'ease-out' });
      animation.onfinish = animation.oncancel = function () { body.style.display = ''; body.style.overflow = ''; };
    });
  }

  function saveProjectOpen(name, keep, close) {
    if (!keep && !close) S.open.clear();
    if (name && close) S.open.delete(name);
    else if (name) S.open.add(name);
    localStorage.setItem('sw-open', JSON.stringify(Array.from(S.open)));
  }

  // ---- project groups: a vertical tab strip beside the list — All (every project) + one tab per group
  // (groups in the order their first project has; each group has its own colour; drop a project on a tab to move it there)
  function groupNames() {
    var out = [];
    S.projects.forEach(function (p) { if (p.group && out.indexOf(p.group) < 0) out.push(p.group); });
    newGroups().forEach(function (g) { if (out.indexOf(g) < 0) out.push(g); });
    return out;
  }
  // groups this browser knows besides the ones its projects name (made with +, or emptied by a move)
  function newGroups() {
    try { var v = JSON.parse(localStorage.getItem('sw-new-groups') || '[]'); return Array.isArray(v) ? v.filter(function (g) { return typeof g === 'string' && g; }) : []; } catch (e) { return []; }
  }
  // kept until Ungroup / rename, even while it has projects: a refresh that comes back with an older list
  // (or the last project moved out) never makes the group vanish
  function setNewGroups(list) {
    localStorage.setItem('sw-new-groups', JSON.stringify(list.filter(function (g, i) { return g && list.indexOf(g) === i; })));
  }
  function newGroup(p) {                              // + : a new group (with the project dropped on it)
    promptDlg('New group', '').then(function (v) {
      var g = String(v || '').split(/\s+/).filter(Boolean).join(' ').slice(0, 40);
      if (!g) return;
      if (p) { localStorage.setItem('sw-group-tab', g); setGroup(p, g); return; }
      setNewGroups(newGroups().concat([g]));
      setGroupTab(g);
    });
  }
  function groupTab() {
    var g = localStorage.getItem('sw-group-tab') || '';
    return g && groupNames().indexOf(g) >= 0 ? g : '';
  }
  function setGroupTab(g) { localStorage.setItem('sw-group-tab', g || ''); renderProjects(); }
  function groupColor(g) {
    var p = S.projects.filter(function (x) { return x.group === g && x.groupColor; })[0];
    return (p && p.groupColor) || autoColor('group:' + g);
  }
  function groupTabs(gs, cur) {
    function tab(g, label, n) {
      var c = g ? groupColor(g) : 'var(--faint)';
      var el = h('button', { class: 'pg-tab' + (g === cur ? ' on' : ''), style: '--gc:' + c, dir: 'auto',
        title: (g ? g : 'All projects') + ' · ' + plural(n, 'project') + (g ? '\nclick again or right-click: rename, colour, ungroup' : ''),
        onclick: function () { if (g && g === cur) groupMenu(g, el); else setGroupTab(g); },
        oncontextmenu: function (e) { if (!g) return; e.preventDefault(); groupMenu(g, el); } },
        h('span', { class: 'pg-label' }, label), h('span', { class: 'pg-n' }, String(n)));
      el.dataset.group = g;
      return el;
    }
    var count = {};
    S.projects.forEach(function (p) { if (p.group) count[p.group] = (count[p.group] || 0) + 1; });
    var add = h('button', { class: 'pg-tab pg-add', title: 'New group — or drop a project here to put it in a new group', onclick: function () { newGroup(null); } },
      h('span', { class: 'pg-label' }, '+'));
    add.dataset.add = '1';
    return [tab('', 'All', S.projects.length)].concat(gs.map(function (g) { return tab(g, g, count[g] || 0); }), [add]);
  }
  // a change made here: a projects refresh already on its way carries the list from before it — drop it
  function projChanged() { S.projGen = (S.projGen || 0) + 1; }
  function setGroup(p, g) {
    var old = p.group || '';
    projChanged();
    return api('POST', 'group/' + encodeURIComponent(p.name), { group: g }).then(function (d) {
      projChanged();
      // a group never vanishes because its last project moved out: only Ungroup removes it
      if (old && old !== d.group) setNewGroups(newGroups().concat([old]));
      p.group = d.group;
      renderProjects();
      refreshProjects();
    }).catch(fail);
  }
  function groupDialog(p) {
    var gs = groupNames();
    var inp = h('input', { class: 'inp', placeholder: 'New group name', maxlength: 40 });
    function pick(g) { md.close(); setGroup(p, g); }
    function add() { if (inp.value.trim()) pick(inp.value); }
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') add(); });
    var md = openModal({
      title: 'Group — ' + pTitle(p), size: 'sm',
      body: [gs.length ? h('div', { class: 'pgroup-pick' }, gs.map(function (g) {
        return h('button', { class: 'btn' + (g === p.group ? ' primary' : ''), dir: 'auto', style: 'border-left:3px solid ' + groupColor(g), onclick: function () { pick(g); } }, g);
      })) : null,
        h('div', { class: 'row', style: 'gap:6px;margin-top:10px' },
          inp, h('button', { class: 'btn primary', onclick: add }, 'Add'))].filter(Boolean),
      foot: [p.group ? h('button', { class: 'btn', onclick: function () { pick(''); } }, 'No group') : null, h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel')].filter(Boolean)
    });
    setTimeout(function () { inp.focus(); }, 40);
  }
  function renameGroup(g, to) {
    projChanged();
    return api('POST', 'groups/rename', { from: g, to: to }).then(function () {
      projChanged();
      if (groupTab() === g) localStorage.setItem('sw-group-tab', to || '');
      S.projects.forEach(function (p) { if (p.group === g) p.group = to; });
      setNewGroups(newGroups().map(function (x) { return x === g ? to : x; }));
      renderProjects();
      refreshProjects();
    }).catch(fail);
  }
  function groupColorDialog(g) {
    var cur = groupColor(g);
    function save(c) {
      api('POST', 'groups/color', { group: g, color: c }).then(function () {
        md.close();
        S.projects.forEach(function (p) { if (p.group === g) p.groupColor = c; });
        renderProjects();
        refreshProjects();
      }).catch(fail);
    }
    var custom = h('input', { type: 'color', value: cur, title: 'Any colour', onchange: function () { save(custom.value); } });
    var md = openModal({
      title: 'Colour — ' + g, size: 'sm',
      body: [h('div', { class: 'swatches' }, PALETTE.map(function (c) {
        return h('button', { class: 'swatch' + (c === cur ? ' on' : ''), style: 'background:' + c, title: c, onclick: function () { save(c); } });
      }), h('label', { class: 'swatch custom', title: 'Pick any colour' }, '+', custom))],
      foot: [h('button', { class: 'btn', onclick: function () { save(''); } }, 'Automatic'),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')]
    });
  }
  function groupMenu(g, anchor) {
    menuAt(anchor, [
      { header: g },
      { label: 'Rename group…', action: function () { promptDlg('Rename group “' + g + '”', g).then(function (v) { if (v !== null && v.trim()) renameGroup(g, v); }); } },
      { label: 'Colour…', action: function () { groupColorDialog(g); } },
      { label: 'Ungroup', action: function () { renameGroup(g, ''); } }
    ]);
  }

  var _dragProjName = null;
  function setupProjDrag(root) {
    root.addEventListener('dragstart', function (e) {
      var el = e.target.closest('.proj');
      if (!el) return;
      _dragProjName = el.dataset.proj;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', _dragProjName);
      setTimeout(function () { el.classList.add('dragging'); }, 0);
    });
    root.addEventListener('dragend', function (e) {
      _dragProjName = null;
      root.querySelectorAll('.proj, .pg-tab').forEach(function (el) {
        el.classList.remove('dragging', 'drop-before', 'drop-after', 'drop-in');
      });
    });
    root.addEventListener('dragover', function (e) {
      if (!_dragProjName) return;
      var gh = e.target.closest('.pg-tab');
      var el = gh ? null : e.target.closest('.proj');
      if (!gh && (!el || el.dataset.proj === _dragProjName)) return;
      e.preventDefault();
      root.querySelectorAll('.proj, .pg-tab').forEach(function (x) { x.classList.remove('drop-before', 'drop-after', 'drop-in'); });
      if (gh) { gh.classList.add('drop-in'); return; }      // All = out of its group, + = a new group
      var r = el.getBoundingClientRect();
      var before = e.clientY < r.top + r.height / 2;
      el.classList.toggle('drop-before', before);
      el.classList.toggle('drop-after', !before);
    });
    root.addEventListener('dragleave', function (e) {
      if (!e.relatedTarget || !root.contains(e.relatedTarget)) {
        root.querySelectorAll('.proj, .pg-tab').forEach(function (el) { el.classList.remove('drop-before', 'drop-after', 'drop-in'); });
      }
    });
    root.addEventListener('drop', function (e) {
      if (!_dragProjName) return;
      var gh = e.target.closest('.pg-tab');
      var target = gh ? null : e.target.closest('.proj');
      if (!gh && !target) return;
      e.preventDefault();
      var before = target && target.classList.contains('drop-before');
      root.querySelectorAll('.proj, .pg-tab').forEach(function (el) { el.classList.remove('drop-before', 'drop-after', 'dragging', 'drop-in'); });
      var moved = S.projects.filter(function (p) { return p.name === _dragProjName; })[0];
      if (!moved) return;
      if (gh) {
        if (gh.dataset.add) newGroup(moved);
        else if ((moved.group || '') !== (gh.dataset.group || '')) setGroup(moved, gh.dataset.group || '');
        return;
      }
      var to = S.projects.filter(function (p) { return p.name === target.dataset.proj; })[0];
      if (!to || to === moved) return;
      var pins = projectPins();
      if (pins.has(moved.name) !== pins.has(to.name)) {
        toast('Pin or unpin the project before moving it across pinned rows.'); return;
      }
      // reorder the whole list (projects of other group tabs keep their place), optimistic
      var rest = S.projects.filter(function (p) { return p !== moved; });
      var i = rest.indexOf(to);
      rest.splice(before ? i : i + 1, 0, moved);
      S.projects = rest;
      var names = rest.map(function (p) { return p.name; });
      renderProjects();
      projChanged();
      api('POST', 'projects/order', { order: names }).then(projChanged, fail);
    });
  }

  // the Sync button's mark: the worst first — guard / error / conflicts / copying / syncing / paused / ✓
  function syncBadgeInfo(p) {
    var y = p.sync || {};
    if (y.guard) return ['conflict', '⏸!', 'paused by the sync guard — ' + (y.guard.reason || 'check')];
    if (y.state === 'err') return ['conflict', '✕', y.label + (y.error ? ' — ' + y.error : '')];
    if (y.conflicts) return ['conflict', '!' + y.conflicts, plural(y.conflicts, 'conflict')];
    if (y.progress) return ['ahead', y.progress.percent + '%', progressLabel(y.progress)];
    if (y.state === 'busy') return ['ahead', '⟳', y.label];
    if (y.paused || y.state === 'paused') return ['changes', '⏸', 'paused'];
    if (y.state === 'warn' || y.state === 'unknown') return ['changes', '?', y.label || 'unknown'];
    return ['clean', '✓', y.label || 'in sync'];
  }
  function syncBadge(p) {
    var b = syncBadgeInfo(p), ew = p.elsewhereWork || [];
    return h('span', { class: 'gbs' }, h('span', { class: 'gb ' + b[0] + (b[1] === '⟳' ? ' spin' : ''), title: b[2] }, b[1]),
      ew.length ? h('span', { class: 'gb changes', title: ew.map(function (w) {
        return w.name + ': ' + [w.changes ? plural(w.changes, 'file') + ' not committed' : '', w.ahead ? plural(w.ahead, 'commit') + ' not pushed' : ''].filter(Boolean).join(', ');
      }).join('\n') + ' — Sync → Computers' }, '⚒↑') : null);
  }

  function projEl(p, count, pinned) {
    var open = S.open.has(p.name);

    var sync = p.sync;
    var dot = sync ? sync.state : (p.localExists || p.remote ? 'ok' : '');
    var pcSt = p.localOnly && window.SWComputers && window.SWComputers.fresh() ? window.SWComputers.buildState(p.name) : null;
    var el = h('div', { class: 'proj' + (open ? ' open' : '') + (pcSt && !pcSt.ok ? ' pc-off' : ''), style: '--pc:' + (p.color || autoColor(p.name)) });
    el.classList.toggle('current', !!S.active && S.active.info.spec.project === p.name);
    el.classList.toggle('is-pinned', pinned);
    var pinTitle = pinned ? 'Unpin project' : 'Pin project';
    var pin = h('button', { class: 'proj-pin', title: pinTitle, 'aria-label': pinTitle + ' ' + pTitle(p),
      'aria-pressed': String(pinned), onclick: function (e) { e.stopPropagation(); pinProject(p.name); } }, actionIcon('pin'));
    var more = h('button', { class: 'icon-btn', title: 'More', onclick: function (e) { e.stopPropagation(); projectMenu(p, more); } }, '⋯');
    var tip = [p.title ? 'name: ' + p.name : '', p.remote ? 'server: ' + p.remote : '', p.local ? 'local: ' + p.local : '',
      sync ? 'sync: ' + sync.label + (sync.conflicts ? ', ' + plural(sync.conflicts, 'conflict') : '') : '',
      p.sharedFrom ? 'from: ' + p.sharedFrom + ' (shared between devices)' : ''].filter(Boolean).join('\n');
    el.dataset.proj = p.name;
    function toggle(e) {
      saveProjectOpen(p.name, e.shiftKey, open);
      renderProjectToggle();
      var list = $('#projects')._list;
      var row = Array.from(list.children).find(function (x) { return x.dataset.proj === p.name; });
      if (!row) return;
      var head = row.querySelector('.proj-head');
      var y = head.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (y < list.firstChild.offsetHeight || y + head.offsetHeight > list.clientHeight)
        list.scrollTop += y - list.firstChild.offsetHeight;
      if (e.type === 'keydown') head.focus();
    }
    el.append(h('div', { class: 'proj-head', draggable: 'true', tabindex: '0', 'aria-expanded': String(open),
      title: tip + '\nShift-click to keep other projects open', onclick: toggle,
      onkeydown: function (e) {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(e); }
      } }, h('i', { class: 'proj-caret', 'aria-hidden': 'true' }),
      h('span', { class: 'proj-folder' }, actionIcon('files'), h('i', { class: 'dot ' + (pcSt && !pcSt.ok ? 'err' : dot) })),
      h('span', { class: 'proj-name', dir: 'auto', title: pTitle(p) }, pTitle(p), branchLabel(p)),
      count ? h('span', { class: 'proj-tabs', title: plural(count, 'open tab') }, String(count)) : null, runningBadge(p), p.deviceOnly ? h('span', { class: 'gb clean', title: 'No sync or server mount' }, 'Local only') : window.SWComputers ? window.SWComputers.badge(p) : null, open || !window.SWComputers ? null : window.SWComputers.devBadge(p), open ? null : gitBadges(p.name, true),
      sync && sync.conflicts ? h('span', { class: 'gb conflict', title: plural(sync.conflicts, 'sync conflict') + ' — click to resolve', onclick: function (e) { e.stopPropagation(); syncDetails(p); } }, '⇅' + sync.conflicts) : null,
      S.docker[p.name] && S.docker[p.name].bad ? h('span', { class: 'gb conflict', title: plural(S.docker[p.name].bad, 'container') + ' with problems — click', onclick: function (e) { e.stopPropagation(); dockerDialog(p); } }, '▣' + S.docker[p.name].bad) : null,
      pin, more));

    var pr = sync && sync.progress;
    if (pr) {
      var prLabel = progressLabel(pr);
      el.append(h('div', { class: 'sbar click', title: prLabel + ' — click: what is coming and going', onclick: function (e) { e.stopPropagation(); syncActivity(p); } },
        h('i', { style: 'width:' + pr.percent + '%' }), h('span', null, prLabel)));
    }
    var r = hasRemote(p);
    var body = h('div', { class: 'proj-body' });
    body.append(h('div', { class: 'acts' },
      h('button', { class: 'act', title: 'New chat in this project', onclick: function (e) { e.stopPropagation(); chatMenu(p, e.currentTarget); } }, actionIcon('chat'), 'Chat'),
      h('button', { class: 'act git', disabled: !r && !p.localExists, title: 'Changes, commit, pull, push', onclick: function () { gitDialog(p); } }, actionIcon('git'), 'Git', gitBadges(p.name)),
      sync ? h('button', { class: 'act git sync', title: 'Sync: ' + syncBadgeInfo(p)[2] + ' — click for everything about the sync', onclick: function () { syncDetails(p); } }, actionIcon('sync'), 'Sync', syncBadge(p)) : null,
      h('button', { class: 'act more', title: 'Terminal, VS Code, Docker, ports, history…', onclick: function (e) { e.stopPropagation(); projectMenu(p, e.currentTarget); } }, '⋯')));
    var onPc = (p.buildsOn === 'computers' || p.buildsOn === 'local') && (p.localExists || S.web);   // builds on the user's computer
    var cmdRows = [], offlineRows = [];
    p.commands.forEach(function (c0) {
      var c = onPc ? Object.assign({}, c0, { where: 'local' }) : c0;      // its run commands run there too
      if (S.web && c.where !== 'server') {
        // a command of your computer: from here through Computers while it is connected
        var C = window.SWComputers, rx = C && C.remoteRunning(p, c);
        var pcName = c.devName || 'your computer';
        var up = C && (c.fromDev ? (S.remoteOn || []).indexOf(c.fromDev) >= 0 : S.remoteOnline);
        if (!up) {
          offlineRows.push(h('div', { class: 'cmd off', title: c.cmd + '\nruns on ' + pcName + ' — it is off or not connected (open Simab Workspace there)' },
            h('span', { class: 'ic' }, '▶'), h('span', { class: 'nm' }, c.name), h('span', { class: 'tag' }, '⚒ ' + pcName + ' · off')));
          return;
        }
        cmdRows.push(h('div', { class: 'cmd' + (rx ? ' running' : ''), title: c.cmd + '\nruns on ' + pcName + (rx ? ' — click: output / stop' : ' — click to start it there'),
          onclick: function () { C.remoteRun(p, c); } },
          h('span', { class: 'ic' }, rx ? '■' : '▶'), h('span', { class: 'nm' }, c.name), h('span', { class: 'tag' }, '⚒ ' + pcName)));
        return;
      }
      var t = runningCmd(p.name, c.id);
      var last = t ? null : lastRun(p.name, c.id);
      var res = last ? (last.exitCode === 0 ? h('span', { class: 'res ok', title: 'last run: finished fine' }, '✓') : h('span', { class: 'res err', title: 'last run: exit code ' + last.exitCode }, '✗' + (last.exitCode != null ? last.exitCode : ''))) : null;
      var link = t && t.foundUrl && c.where !== 'server' ? h('a', { class: 'res link', href: t.foundUrl, target: '_blank', rel: 'noopener', title: 'Open ' + t.foundUrl, onclick: function (e) { e.stopPropagation(); } }, '↗') : null;
      cmdRows.push(h('div', { class: 'cmd' + (t ? ' running' : ''), title: c.cmd + (c.cwd ? '\nin ' + c.cwd : '') + (c.where === 'server' ? '\nruns on the server' : '\nruns on this computer') + (c.shared ? '\nshared with the project (.simab.json)' : '') + (t ? '\nclick to stop' : ''),
        onclick: function () { runCommand(p, c); } },
        h('span', { class: 'ic' }, t ? '■' : '▶'), h('span', { class: 'nm' }, c.name), res, link,
        h('span', { class: 'tag' }, (c.shared ? '⇄ ' : '') + (c.where === 'server' ? (S.web ? 'server' : 'srv') : 'loc'))));
    });
    // many run commands: the first CMD_LIMIT (and any running one) stay, the rest fold behind "N more"
    var extra = cmdRows.length > CMD_LIMIT + 1 ? cmdRows.filter(function (row, i) { return i >= CMD_LIMIT && !row.classList.contains('running'); }) : [];
    extra.forEach(function (row) { row.classList.add('extra'); });
    function section(icon, label, rows) {
      var block = h('section', { class: 'project-section project-' + icon },
        h('div', { class: 'project-section-title' }, actionIcon(icon), label,
          rows.length ? h('span', null, String(rows.length)) : null), rows);
      body.append(block);
      return block;
    }
    if (offlineRows.length) cmdRows.push(h('details', null, h('summary', { class: 'muted' }, 'Offline (' + offlineRows.length + ')'), offlineRows));
    var commands = section('terminal', 'Commands', cmdRows);
    if (S.cmdsOpen.has(p.name)) body.classList.add('all-cmds');
    if (extra.length) commands.append(h('button', { class: 'add-link cmd-more', onclick: function (e) {
      var on = body.classList.toggle('all-cmds');
      if (on) S.cmdsOpen.add(p.name); else S.cmdsOpen.delete(p.name);
      localStorage.setItem('sw-cmds-open', JSON.stringify(Array.from(S.cmdsOpen)));
      e.currentTarget.textContent = cmdMoreLabel(on, extra.length);
    } }, cmdMoreLabel(S.cmdsOpen.has(p.name), extra.length)));
    // "+ run command": always when there is none, otherwise when the pointer is over the project
    commands.append(h('button', { class: 'add-link add-cmd' + (p.commands.length ? ' hov' : ''), onclick: function () { editCommands(p); } }, '+ run command'));
    var services = projectTunnels(p.name).map(tunnelLine).filter(Boolean).concat(shareLines(p));
    if (window.SWComputers) services = services.concat(window.SWComputers.devLines(p));
    if (services.length) section('services', 'Services', services);
    el.append(body);
    return el;
  }

  var CMD_LIMIT = 5;
  function cmdMoreLabel(on, n) { return on ? '▴ less' : '▾ ' + n + ' more'; }

  // ------------------------------------------------------------------ run command editor
  // The folder of a run command: browse the project's folders on the server, keep the path
  // relative to the project ("" = project root); folders outside the project are refused.
  function pickCmdFolder(p, rel, done) {
    api('GET', 'browse?path=' + encodeURIComponent(p.remote)).then(function (d) {
      var root = d.path.replace(/\/$/, '');
      serverFolderDialog({ title: 'Folder of the command — ' + p.name, start: rel ? root + '/' + rel.replace(/^\/+/, '') : root,
        note: 'Pick a folder inside the project (' + root + ').',
        pick: function (path) {
          path = path.replace(/\/$/, '');
          if (path === root) done('');
          else if (path.indexOf(root + '/') === 0) done(path.slice(root.length + 1));
          else toast('Pick a folder inside the project', 'err');
        } });
    }).catch(fail);
  }

  function editCommands(p) {
    var dirsId = 'dirs-' + Math.random().toString(36).slice(2);
    var dirs = h('datalist', { id: dirsId });
    api('GET', 'files/' + encodeURIComponent(p.name)).then(function (d) {
      dirs.replaceChildren.apply(dirs, (d.files || []).filter(function (f) { return /\/$/.test(f); }).slice(0, 3000)
        .map(function (f) { return h('option', { value: f.replace(/\/$/, '') }); }));
    }).catch(function () {});
    var list = h('div');
    function row(c) {
      var name = h('input', { class: 'inp', value: c.name || '', placeholder: 'Name, e.g. web' });
      var where = h('select', { class: 'inp' }, h('option', { value: 'local' }, 'Local'), h('option', { value: 'server' }, 'Server'));
      where.value = S.web ? (c.shared && c.where === 'local' ? 'local' : 'server') : (c.where || 'local');
      if (S.web) { where.disabled = true; where.title = 'In the web version commands run on the server. Local commands: ' + APP_ONLY; }
      var shared = h('input', { type: 'checkbox' });
      shared.checked = !!c.shared;
      var cmd = h('textarea', { class: 'inp mono', rows: 2, value: c.cmd || '', placeholder: 'npm start', spellcheck: 'false' });
      var cwd = h('input', { class: 'inp mono', value: c.cwd || '', placeholder: 'folder (empty = project root)', list: dirsId });
      var url = h('input', { class: 'inp mono', value: c.url || '', placeholder: 'URL to open (optional)' });
      var browse = h('button', { class: 'btn cwd-browse', title: 'Pick a folder of the project on the server', disabled: !hasRemote(p),
        onclick: function () { pickCmdFolder(p, cwd.value.trim(), function (rel) { cwd.value = rel; }); } }, 'Browse…');
      var box = h('div', { class: 'cmd-edit' },
        h('div', { class: 'top' }, name, where,
          h('button', { class: 'icon-btn', title: 'Move up', onclick: function () { var s = box.previousElementSibling; if (s) list.insertBefore(box, s); } }, '↑'),
          h('button', { class: 'icon-btn', title: 'Remove', onclick: function () { box.remove(); } }, '✕')),
        h('div', { class: 'field', style: 'margin-bottom:6px' }, cmd),
        h('div', { class: 'row' }, h('div', { style: 'display:flex;gap:6px;flex:1;min-width:0' }, cwd, browse), url),
        h('label', { class: 'check', style: 'margin-top:6px', title: 'Saved in the project as .simab.json — every device and everyone on the project gets it (commit it to git to share)' },
          shared, ' shared with the project (.simab.json)'));
      box._get = function () { return { id: c.id, name: name.value, where: where.value, cmd: cmd.value, url: url.value, cwd: cwd.value, shared: shared.checked }; };
      return box;
    }
    var own = p.commands.filter(function (c) { return !c.devName; });     // another computer's: edited there
    own.forEach(function (c) { list.append(row(Object.assign({}, c))); });
    var newWhere = S.web || !p.localExists ? 'server' : 'local';
    if (!own.length) list.append(row({ where: newWhere }));
    var sugBtn = h('button', { class: 'btn', onclick: function () {
      api('GET', 'suggest/' + encodeURIComponent(p.name)).then(function (d) {
        if (!d.suggestions.length) { toast('Nothing to suggest (looks for package.json, compose, go.mod)', 'warn'); return; }
        menuAt(sugBtn, d.suggestions.map(function (s) { return { label: s.name, k: s.where, action: function () { list.append(row(s)); } }; }));
      }).catch(fail);
    } }, 'Suggest');
    var md = openModal({
      title: 'Run commands — ' + p.name,
      body: [h('div', { class: 'muted', style: 'margin-bottom:10px;font-size:12px' }, S.web ? 'Each command becomes a ▶ under the project and runs on the server, in its own tab.'
        : 'Each command becomes a ▶ under the project and runs in its own tab. Local runs on this machine (synced folder), Server runs over SSH.'), dirs, list],
      foot: [h('button', { class: 'btn left', onclick: function () { list.append(row({ where: newWhere })); } }, '+ Add'), sugBtn,
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: function () {
          var cmds = Array.prototype.map.call(list.children, function (b) { return b._get(); }).filter(function (c) { return c.name.trim() || c.cmd.trim(); });
          api('POST', 'commands/' + encodeURIComponent(p.name), { commands: cmds }).then(function () { md.close(); refreshProjects(); }).catch(fail);
        } }, 'Save')]
    });
  }

  // Browse folders on the server: click a folder to go into it; the folder you are in is the one picked.
  function folderPicker(onChange, start) {
    var cur = '', showHidden = false, data = null;
    var pathIn = h('input', { class: 'inp mono', placeholder: '~/my-project', spellcheck: 'false', autocomplete: 'off' });
    var list = h('div', { class: 'flist' }, h('div', { class: 'muted', style: 'padding:10px' }, 'Loading folders on the server…'));
    var crumbs = h('div', { class: 'crumbs' });
    var hid = h('input', { type: 'checkbox' });
    hid.addEventListener('change', function () { showHidden = hid.checked; render(); });
    pathIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(pathIn.value.trim() || '~'); } });
    function render() {
      if (!data) return;
      var parts = data.path.split('/').filter(Boolean), acc = '';
      crumbs.replaceChildren.apply(crumbs, [h('button', { class: 'crumb', title: 'Your home folder', onclick: function () { go('~'); } }, '⌂')]
        .concat([h('button', { class: 'crumb', onclick: function () { go('/'); } }, '/')])
        .concat(parts.map(function (p, i) {
          acc += '/' + p;
          var to = acc;
          return h('button', { class: 'crumb' + (i === parts.length - 1 ? ' on' : ''), onclick: function () { go(to); } }, p + (i < parts.length - 1 ? ' /' : ''));
        })));
      var dirs = data.dirs.filter(function (d) { return showHidden || !d.hidden; });
      var rows = [];
      if (data.parent) rows.push(h('button', { class: 'frow', onclick: function () { go(data.parent); } }, h('span', { class: 'fname mono' }, '..'), h('span', { class: 'ftag' }, 'up')));
      dirs.forEach(function (d) {
        var full = data.path.replace(/\/$/, '') + '/' + d.name;
        rows.push(h('button', { class: 'frow', title: full + (d.project ? '\nalready added as ' + d.project : ''), onclick: function () { go(full); } },
          h('span', { class: 'fname mono' }, d.name),
          d.git ? h('span', { class: 'ftag' }, 'git') : null,
          d.project ? h('span', { class: 'ftag done' }, d.project) : null));
      });
      if (!dirs.length) rows.push(h('div', { class: 'muted', style: 'padding:10px' }, 'No folders inside'));
      list.replaceChildren.apply(list, rows);
    }
    function go(path) {
      api('GET', 'browse?path=' + encodeURIComponent(path)).then(function (d) {
        data = d; cur = d.path;
        pathIn.value = d.path;
        list.scrollTop = 0;
        render();
        onChange(d);
      }).catch(function (e) { list.replaceChildren(h('div', { class: 'add-err' }, e.message)); });
    }
    go(start || '~');
    var el = h('div', { class: 'fpick' }, crumbs, list,
      h('div', { class: 'fpick-foot' }, pathIn, h('label', { class: 'check', style: 'margin:0;flex:none' }, hid, h('span', null, 'hidden'))));
    el.value = function () { return pathIn.value.trim(); };
    return el;
  }

  // A server folder in a window of its own: go into folders and out again, then pick one.
  // opts: { title, start, note, newName (offer "Inside it: <newName>"), pick(path) }
  function serverFolderDialog(opts) {
    var cur = null;
    var useBtn = h('button', { class: 'btn' }, 'Use this folder');
    var insideBtn = opts.newName ? h('button', { class: 'btn primary' }) : null;
    var newBtn = h('button', { class: 'btn', title: 'A new folder inside the one you are in' }, 'New folder…');
    var picker = folderPicker(function (d) {
      cur = d;
      useBtn.disabled = newBtn.disabled = false;
      if (insideBtn) {
        var taken = d.dirs.some(function (x) { return x.name === opts.newName; });
        insideBtn.textContent = 'Inside it: ' + opts.newName;
        insideBtn.title = (d.path.replace(/\/$/, '') + '/' + opts.newName) + (taken ? ' (exists — it must be empty)' : ' (new)');
      }
    }, opts.start);
    useBtn.disabled = newBtn.disabled = true;
    function done(path) { md.close(); opts.pick(path); }
    useBtn.addEventListener('click', function () { if (cur) done(cur.path); });
    if (insideBtn) insideBtn.addEventListener('click', function () { if (cur) done(cur.path.replace(/\/$/, '') + '/' + opts.newName); });
    newBtn.addEventListener('click', function () {
      if (!cur) return;
      promptDlg('New folder in ' + cur.path, '').then(function (n) {
        if (!n) return;
        if (/[\/]/.test(n) || n === '.' || n === '..') { toast('A folder name only — no /', 'err'); return; }
        done(cur.path.replace(/\/$/, '') + '/' + n);
      });
    });
    var md = openModal({ title: opts.title || 'Folder on the server', body: [
      h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:10px' }, opts.note || 'Click a folder to go into it, .. to go back up.'),
      picker],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), h('span', { class: 'grow' }), newBtn, useBtn, insideBtn].filter(Boolean) });
    return md;
  }

  // a server folder field: typed, or chosen with Browse…
  function serverFolderField(label, input, opts) {
    var browse = h('button', { class: 'btn', type: 'button', title: 'Browse the folders on the server', style: 'flex:none', onclick: function () {
      var o = typeof opts === 'function' ? opts() : (opts || {});
      var v = input.value.trim();
      serverFolderDialog(Object.assign({ start: v ? v.replace(/\/[^/]*$/, '') || v : '~', pick: function (path) {
        input.value = path;
      } }, o));
    } }, 'Browse…');
    return h('div', { class: 'field' }, h('label', null, label), h('div', { style: 'display:flex;gap:6px' }, input, browse));
  }

  // Add project — all in the window: download from the server, upload from this machine, or server-only
  function addManualProject() {
    var mode = 'download', folders = null, pickedRemote = '', picker = null, pickedInfo = null;
    var name = h('input', { class: 'inp mono', placeholder: 'empty = folder name' });
    var local = h('input', { class: 'inp mono', placeholder: '~/projects/my-project' });
    var remote = h('input', { class: 'inp mono', placeholder: '~/my-project' });
    var git = h('input', { type: 'checkbox', checked: false });
    // the first copy: Mutagen alone sends one file at a time; N = that many ssh connections at once
    var streams = h('select', { class: 'inp' }, [[0, 'One by one (sync only)'], [2, '2 at once'], [4, '4 at once'], [8, '8 at once'], [16, '16 at once']]
      .map(function (o) { return h('option', { value: String(o[0]) }, o[1]); }));
    streams.value = localStorage.getItem('sw-copy-streams') || '4';
    if (!streams.value) streams.value = '4';
    var ign = h('textarea', { class: 'inp mono', rows: 4, spellcheck: 'false', placeholder: 'node_modules\n/dist\n*.log' });
    var ignNote = h('div', { class: 'muted', style: 'font-size:11.5px;margin-top:4px;min-height:15px' });
    var ignLoading = false;
    ign.value = (S.defaultIgnores || []).join('\n');
    ign.addEventListener('input', function () { ign.dataset.edited = '1'; ignNote.textContent = ''; });

    var ignSeq = 0;  // cancel stale gitignore loads when path changes
    function loadGitignore(path) {
      if (ign.dataset.edited) return;
      var seq = ++ignSeq;
      ignNote.textContent = 'Reading .gitignore…';
      api('GET', 'server-gitignore?remote=' + encodeURIComponent(path)).then(function (d) {
        if (seq !== ignSeq || pickedRemote !== path || ign.dataset.edited) return;
        if (d.entries && d.entries.length) {
          ign.value = d.entries.join('\n');
          var files = d.files || [];
          ignNote.textContent = files.length ? 'From ' + files.join(', ') : 'From .gitignore';
        } else {
          ign.value = (S.defaultIgnores || []).join('\n');
          ignNote.textContent = 'No .gitignore — using defaults';
        }
      }).catch(function () {
        if (seq !== ignSeq) return;
        ign.value = (S.defaultIgnores || []).join('\n');
        ignNote.textContent = '';
      });
    }

    // a folder my other computers already sync: their Not synced list wins over gitignore
    function sharedIgnores(path) {
      api('GET', 'shared-ignores?remote=' + encodeURIComponent(path)).then(function (d) {
        if (d && d.ignores && d.ignores.length && !ign.dataset.edited && pickedRemote === path) {
          ++ignSeq;  // cancel any in-flight gitignore load
          ign.value = d.ignores.join('\n');
          ignNote.textContent = 'From another computer’s sync settings';
        }
      }).catch(function () {});
    }
    var errBox = h('div', { class: 'add-err hidden' });
    var list = h('div', { class: 'flist' }, h('div', { class: 'muted', style: 'padding:10px' }, 'Loading folders on the server…'));
    var filter = h('input', { class: 'inp', placeholder: 'Filter folders', autocomplete: 'off' });
    filter.addEventListener('input', renderFolders);

    var pickedNote = h('div', { class: 'muted mono', style: 'font-size:11.5px;margin-top:4px;min-height:15px' });
    function renderFolders() {
      pickedNote.textContent = pickedRemote ? 'Picked: ' + pickedRemote : '';
      if (!folders) return;
      var q = filter.value.trim().toLowerCase();
      var shown = folders.filter(function (f) { return !q || f.name.toLowerCase().indexOf(q) >= 0; });
      if (!shown.length) { list.replaceChildren(h('div', { class: 'muted', style: 'padding:10px' }, 'No folders')); return; }
      list.replaceChildren.apply(list, shown.map(function (f) {
        return h('button', { class: 'frow' + (f.path === pickedRemote ? ' on' : ''), disabled: !!f.project,
          title: f.project ? 'Already synced as ' + f.project : f.path,
          onclick: function () {
            pickedRemote = f.path;
            sharedIgnores(f.path);
            loadGitignore(f.path);
            if (!local.value || local.dataset.auto) { local.value = '~/' + f.name; local.dataset.auto = '1'; if (local._upd) local._upd(); }
            renderFolders();
          } },
          h('span', { class: 'fname mono' }, f.name),
          f.git ? h('span', { class: 'ftag' }, f.git === 'repo' ? 'git' : 'git inside') : null,
          f.project ? h('span', { class: 'ftag done' }, 'synced') : null);
      }));
    }
    function loadFolders() {
      if (folders) { renderFolders(); return; }
      api('GET', 'server-folders').then(function (d) { folders = d.folders; renderFolders(); })
        .catch(function (e) { list.replaceChildren(h('div', { class: 'add-err' }, e.message)); });
    }
    local.addEventListener('input', function () { delete local.dataset.auto; });
    name.addEventListener('input', function () { delete name.dataset.auto; });

    var gitRow = function () {
      var reloadBtn = h('button', { class: 'btn', type: 'button', style: 'flex:none;font-size:12px', title: 'Read ignore patterns from .gitignore files in this project', onclick: function () {
        delete ign.dataset.edited;
        ignNote.textContent = '';
        ign.value = '';
        var path = pickedRemote || remote.value.trim();
        if (path) loadGitignore(path); else { ign.value = (S.defaultIgnores || []).join('\n'); ignNote.textContent = 'Pick a folder first'; }
      } }, 'From .gitignore');
      return [h('div', { class: 'field' },
        h('div', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:4px' }, h('label', { style: 'margin:0' }, 'Not synced'), reloadBtn),
        ign, ignNote,
        h('div', { class: 'muted', style: 'font-size:11.5px;margin-top:2px' }, 'One per line: ', h('span', { class: 'mono' }, 'node_modules'), ' anywhere, ',
          h('span', { class: 'mono' }, '/dist'), ' only at the top, ', h('span', { class: 'mono' }, '*.log'), ' by name.')),
        h('label', { class: 'check' }, git, h('span', null, 'Sync the .git folders too', h('small', null, 'Off: Git runs on the server only. On: Git works the same on both sides.'))),
        h('div', { class: 'field' }, h('label', null, 'First copy'), streams,
          h('div', { class: 'muted', style: 'font-size:11.5px;margin-top:4px' }, 'More at once = faster with many files. Then the sync takes over.'))];
    };
    var forms = {
      localonly: function () {
        var on = S.pc && S.pc.on;
        return [h('div', { class: 'pc-note', style: 'margin:0 0 10px' },
          'Nothing goes to the server: it sees this folder live (a mount) while this computer is connected. Claude uses all its own tools; '
          + 'every command it runs (build, npm, git, tests…) runs here, on this computer.'),
          on ? null : h('div', { class: 'pc-note err', style: 'margin:0 0 10px' }, 'Connect this computer first: ⚙ → Computers → Connect this computer.'),
          localFolderField('Folder on this computer', local),
          h('div', { class: 'field' }, h('label', null, 'Name'), name)];
      },
      download: function () {
        loadFolders();
        var deeper = h('button', { class: 'btn', type: 'button', style: 'flex:none', title: 'Any folder on the server, not only the ones in your home', onclick: function () {
          serverFolderDialog({ title: 'Folder to download', start: pickedRemote || '~', pick: function (path) {
            pickedRemote = path;
            sharedIgnores(path);
            loadGitignore(path);
            var base = path.replace(/\/$/, '').split('/').pop();
            if (!local.value || local.dataset.auto) { local.value = '~/' + base; local.dataset.auto = '1'; if (local._upd) local._upd(); }
            renderFolders();
          } });
        } }, 'Browse…');
        return [h('div', { class: 'field' }, h('label', null, 'Folder on the server'), h('div', { style: 'display:flex;gap:6px' }, filter, deeper), list, pickedNote),
          h('div', { class: 'row' },
            localFolderField('Put it on this machine at', local),
            h('div', { class: 'field' }, h('label', null, 'Name'), name))].concat(gitRow());
      },
      upload: function () {
        return [localFolderField('Folder on this machine', local),
          h('div', { class: 'row' },
            serverFolderField('Folder on the server', remote, function () {
              var base = local.value.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop();
              return { title: 'Where to put it on the server',
                note: 'Go to the folder it should go in. The server folder must be new or empty.',
                newName: base && base !== '~' ? base : '' };
            }),
            h('div', { class: 'field' }, h('label', null, 'Name'), name)),
          h('div', { class: 'muted', style: 'font-size:11.5px;margin:-6px 0 10px' }, 'Empty server folder = ~/<folder name>. It must be new or empty.')].concat(gitRow());
      },
      list: function () {
        picker = folderPicker(function (d) {
          pickedInfo = d;
          var base = d.path.split('/').filter(Boolean).pop() || '';
          if (!name.value || name.dataset.auto) { name.value = base.replace(/[^A-Za-z0-9._-]/g, '-'); name.dataset.auto = '1'; }
          note.textContent = d.project ? 'Already added as “' + d.project + '”.' : d.git ? 'A Git repository.' : (d.dirs.some(function (x) { return x.git; }) ? 'Has Git repositories inside.' : '');
        });
        var note = h('div', { class: 'muted', style: 'font-size:11.5px;min-height:15px;margin:-4px 0 8px' });
        return [h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:10px' }, 'Pick the project folder on the server: click a folder to open it — the folder you are in is the one added.'),
          h('div', { class: 'field' }, h('label', null, 'Folder on the server'), picker), note,
          h('div', { class: 'row' },
            h('div', { class: 'field' }, h('label', null, 'Name'), name),
            S.web ? null : h('div', { class: 'field' }, h('label', null, 'Folder on this machine (optional)'), local))];
      }
    };
    var area = h('div');
    var go = h('button', { class: 'btn primary', onclick: submit });
    var modes = S.web ? [['list', 'Server folder', 'Work on it on the server'], ['download', 'Sync to my computer', 'installed app only', true], ['upload', 'Upload from my computer', 'installed app only', true]]
      : [['download', 'From the server', 'Download, then keep in sync'], ['upload', 'From this machine', 'Upload, then keep in sync'], ['list', 'Server only', 'No sync, work on the server'],
        ['localonly', 'Local only', 'Files stay on this computer; Claude on the server works on them']];
    var seg = h('div', { class: 'seg' + (modes.length > 3 ? ' seg4' : '') });
    function show(m) {
      mode = m;
      errBox.classList.add('hidden');
      seg.replaceChildren.apply(seg, modes.map(function (x) {
        return h('button', { class: 'segb' + (x[0] === m ? ' on' : ''), disabled: !!x[3], title: x[3] ? APP_ONLY : null, onclick: function () { show(x[0]); } }, h('b', null, x[1]), h('small', null, x[2]));
      }));
      area.replaceChildren.apply(area, forms[m]().filter(Boolean));
      go.textContent = { download: 'Download & sync', upload: 'Upload & sync', list: 'Add', localonly: 'Add' }[m];
    }
    function fail2(e) { go.disabled = false; go.textContent = { download: 'Download & sync', upload: 'Upload & sync', list: 'Add', localonly: 'Add' }[mode]; errBox.textContent = e.message; errBox.classList.remove('hidden'); }
    function submit() {
      errBox.classList.add('hidden');
      if (mode === 'localonly') {
        if (!local.value.trim()) { local.focus(); errBox.textContent = 'Which folder on this computer?'; errBox.classList.remove('hidden'); return; }
        go.disabled = true;
        go.textContent = 'Adding…';
        api('POST', 'pc/local', { name: name.value.trim(), local: local.value.trim() }).then(function (d) {
          md.close();
          var n = d.project.name;
          S.projectView = 'all'; saveProjectOpen(n);
          if (d.mount && d.mount !== 'ok') toast(n + ': the server could not open it yet — ' + d.mount, 'warn', { timeout: 12000 });
          else toast(n + ': added — Claude works on it while this computer is connected', 'ok');
          refreshProjects();
          if (window.SWComputers) window.SWComputers.refresh();
        }).catch(fail2);
        return;
      }
      if (mode === 'list') {
        var rp = picker ? picker.value() : remote.value.trim();
        if (!rp) { errBox.textContent = 'Pick a folder on the server.'; errBox.classList.remove('hidden'); return; }
        if (pickedInfo && pickedInfo.project && pickedInfo.path === rp) { errBox.textContent = 'This folder is already the project “' + pickedInfo.project + '”.'; errBox.classList.remove('hidden'); return; }
        if (!name.value.trim()) { name.focus(); errBox.textContent = 'Give it a name.'; errBox.classList.remove('hidden'); return; }
        api('POST', 'manual', { name: name.value.trim(), local: S.web ? '' : local.value, remote: rp }).then(function () {
          md.close();
          S.projectView = 'all'; saveProjectOpen(name.value.trim());
          refreshProjects();
        }).catch(fail2);
        return;
      }
      if (mode === 'download' && !pickedRemote) { errBox.textContent = 'Pick a folder on the server.'; errBox.classList.remove('hidden'); return; }
      if (mode === 'upload' && !local.value.trim()) { local.focus(); errBox.textContent = 'Which folder on this machine?'; errBox.classList.remove('hidden'); return; }
      go.disabled = true;
      go.textContent = 'Setting up…';
      localStorage.setItem('sw-copy-streams', streams.value);
      api('POST', 'add-project', { mode: mode, remote: mode === 'download' ? pickedRemote : remote.value.trim(), local: local.value.trim(), name: name.value.trim(), git: git.checked,
        streams: +streams.value || 0,
        ignores: ign.value.split(/[\n,]/).map(function (x) { return x.trim(); }).filter(Boolean) })
        .then(function (d) {
          md.close();
          if (d.project) { S.projectView = 'all'; saveProjectOpen(d.project); }
          toast((d.project || 'Project') + ': ' + (mode === 'download' ? 'downloading' : 'uploading') + ' in the background — progress shows under the project', 'ok', { timeout: 7000 });
          refreshProjects();
        }).catch(fail2);
    }
    var md = openModal({ title: 'Add project', body: [seg, h('div', { style: 'height:12px' }), area, errBox],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
    show(S.web ? 'list' : 'download');
  }

  // ------------------------------------------------------------------ settings
  function settingsDialog() {
    var s = S.settings, f = {};
    var snd = soundRows();
    function inp(k, attrs) { f[k] = h('input', Object.assign({ class: 'inp', value: s[k] === undefined ? '' : String(s[k]) }, attrs || {})); return f[k]; }
    function sel(k, opts) { f[k] = h('select', { class: 'inp' }, opts.map(function (o) { return h('option', { value: o[0] }, o[1]); })); f[k].value = s[k]; return f[k]; }
    function chk(k, label, help) { f[k] = h('input', { type: 'checkbox', checked: !!s[k] }); return h('label', { class: 'check' }, f[k], h('span', null, label, help ? h('small', null, help) : null)); }
    function field(label, el) { return h('div', { class: 'field' }, h('label', null, label), el); }

    function appearance() {
      return h('div', { class: 'appearance-grid' },
        field('Theme', sel('uiTheme', [['graphite', 'Graphite'], ['midnight', 'Midnight'], ['contrast', 'High contrast']])),
        field('Interface font', sel('uiFont', [['geist', 'Geist'], ['system', 'System'], ['mono', 'Geist Mono']])),
        field('Chat text (px)', inp('chatSize', { type: 'number', min: 11, max: 24, class: 'inp' })),
        field('Line spacing (%)', inp('chatLeading', { type: 'number', min: 125, max: 225, class: 'inp' })));
    }
    function providerField() {
      var options = [['codex', S.web ? 'Codex · server' : 'Codex · this computer'], ['claude', 'Claude · server']];
      if (!S.web) options.splice(1, 0, ['codex-server', 'Codex · server']);
      else if (s.chatProvider === 'codex-server') options[0][0] = 'codex-server';
      return field('Default for new chats', sel('chatProvider', options));
    }

    // --- server connection (what `simabworkspace setup` asked in the terminal)
    var cUser = h('input', { class: 'inp mono', placeholder: 'user' });
    var cHost = h('input', { class: 'inp mono', placeholder: 'server.example.com' });
    var cPort = h('input', { class: 'inp mono', placeholder: '22' });
    var cKey = h('select', { class: 'inp mono' });
    var connMsg = h('div', { class: 'conn-msg muted' }, 'Loading…');
    var pw = h('input', { class: 'inp', type: 'password', placeholder: 'Server password (used once, not saved)', autocomplete: 'off' });
    var pwRow = h('div', { class: 'row hidden', style: 'align-items:center;margin-top:8px' }, pw,
      h('button', { class: 'btn', style: 'flex:none', onclick: installKey }, 'Install key'));
    var autostart = h('input', { type: 'checkbox' });
    var loginStart = h('input', { type: 'checkbox' });
    var loginRow = h('label', { class: 'check hidden' }, loginStart, h('span', null, 'Start at login',
      h('small', null, 'Runs in the background when you sign in to this computer (no window); syncing starts with it.')));
    var daemonInfo = h('span', { class: 'daemon-state', role: 'status' }, 'Checking…');
    function daemonState(running) {
      daemonInfo.textContent = running ? 'Running' : 'Stopped';
      daemonInfo.className = 'daemon-state ' + (running ? 'running' : 'stopped');
    }

    function fillKeys(keys, cur) {
      cKey.replaceChildren.apply(cKey, [h('option', { value: '' }, 'default ssh keys')].concat(keys.map(function (k) {
        return h('option', { value: k.path }, k.path.replace(/^.*\/\.ssh\//, '~/.ssh/') + '  ' + k.type + (k.comment ? '  ' + k.comment : ''));
      })));
      cKey.value = cur || '';
    }
    function showStatus(st) {
      if (st.ssh === 'ok') { connMsg.className = 'conn-msg ok'; connMsg.textContent = '● Connected — password-less login works.'; pwRow.classList.add('hidden'); }
      else if (st.ssh === 'unconfigured') { connMsg.className = 'conn-msg warn'; connMsg.textContent = 'Fill in the server and save.'; }
      else {
        connMsg.className = 'conn-msg err';
        connMsg.textContent = '● Cannot log in without a password' + (st.sshError ? ' — ' + st.sshError : '') + '. Choose or create a key, then install it on the server with your password (once).';
        pwRow.classList.remove('hidden');
      }
    }
    function saveConn() {
      connMsg.className = 'conn-msg muted'; connMsg.textContent = 'Testing…';
      return api('POST', 'connection', { user: cUser.value, host: cHost.value, port: cPort.value, key: cKey.value })
        .then(function (st) { showStatus(st); return api('GET', 'state').then(function (x) { S.server = x.server; refreshStatus(false); renderProjects(); }); })
        .catch(function (e) { connMsg.className = 'conn-msg err'; connMsg.textContent = e.message; });
    }
    function createKey() {
      api('POST', 'ssh-key/create').then(function (d) { fillKeys(d.keys, d.key); toast('Key created: ' + d.key, 'ok'); saveConn(); }).catch(fail);
    }
    function installKey() {
      if (!pw.value) { pw.focus(); return; }
      connMsg.className = 'conn-msg muted'; connMsg.textContent = 'Installing the key on the server…';
      api('POST', 'connection', { user: cUser.value, host: cHost.value, port: cPort.value, key: cKey.value })
        .then(function () { return api('POST', 'ssh-key/install', { password: pw.value }); })
        .then(function (st) { pw.value = ''; showStatus(st); if (st.ssh === 'ok') toast('Key installed — no password needed from now on', 'ok'); })
        .catch(function (e) { pw.value = ''; connMsg.className = 'conn-msg err'; connMsg.textContent = e.message; });
    }
    function service(action) {
      api('POST', 'sync-service/' + action).then(function (d) { daemonState(d.daemon); refreshProjects(); refreshStatus(true); }).catch(fail);
    }
    // --- the browser the window opens in: auto, the system's default, an installed one or a command
    var brSel = h('select', { class: 'inp br-sel' }), brCmd = null;
    function browserField() {
      brCmd = inp('browser', { class: 'inp mono hidden', placeholder: 'command, e.g. firefox {url}' });
      brSel.addEventListener('change', function () {
        var own = brSel.value === 'custom';
        brCmd.classList.toggle('hidden', !own);
        brCmd.value = own ? '' : brSel.value;
        if (own) brCmd.focus();
      });
      fillBrowsers([]);
      return h('div', { class: 'row', style: 'margin-top:8px' }, h('div', { class: 'field' },
        h('label', null, 'Open the window in'), brSel, brCmd,
        h('small', { class: 'muted' }, 'From the next time you open it. Links open in the same browser.')));
    }
    function fillBrowsers(list) {
      var cur = brCmd.value, opts = [['', 'Automatic'], ['default', 'System default browser']]
        .concat(list.map(function (b) { return [b.id, b.name]; }), [['custom', 'Other command…']]);
      brSel.replaceChildren.apply(brSel, opts.map(function (o) { return h('option', { value: o[0] }, o[1]); }));
      var known = opts.some(function (o) { return o[0] === cur && cur !== 'custom'; });
      brSel.value = known ? cur : 'custom';
      brCmd.classList.toggle('hidden', known);
    }
    autostart.addEventListener('change', function () { api('POST', 'autostart', { on: autostart.checked }).catch(fail); });
    loginStart.addEventListener('change', function () {
      api('POST', 'login-start', { on: loginStart.checked }).then(function (d) { loginStart.checked = d.loginStart; }).catch(fail);
    });

    var tr = window.SWTranslate ? window.SWTranslate.pane() : { el: null, save: function () {} };
    function card(title, icon) {
      var items = Array.prototype.slice.call(arguments, 2).filter(Boolean);
      if (!items.length) return null;
      var section = h('section', { class: 'setting-card' }, h('h3', null, actionIcon(icon), title), items);
      if (section.querySelector('.service-panel')) section.dataset.keywords = 'login usage limits';
      return section;
    }
    function page(title, icon, category) {
      return { title: title, icon: icon, category: category, cards: Array.prototype.slice.call(arguments, 3).filter(Boolean) };
    }
    var claudeLogin = sharedLoginCard();
    function proxyCard(scope) {
      var ssh = scope === 'ssh', key = scope + 'Proxy';
      var enabled = chk(key + 'On', 'Enable proxy', ssh
        ? 'Updates ~/.ssh/config for the saved host, including other SSH clients. Reconnect after saving.'
        : 'Applies to new chats. Use an address reachable from the computer or server running the chat.');
      var mode = sel(key + 'Mode', [['system', 'System proxy'], ['http', 'HTTP CONNECT'], ['socks5', 'SOCKS5']]);
      var address = inp(key + 'Address', { placeholder: '127.0.0.1:1080', autocomplete: 'off', spellcheck: false });
      var manual = field('Host and port · no authentication', address);
      var msg = h('div', { class: 'conn-msg muted', role: 'status' });
      var target = h('select', { class: 'inp' },
        !S.web && h('option', { value: 'local' }, 'Codex · this computer'),
        h('option', { value: 'codex' }, 'Codex · server'),
        h('option', { value: 'claude' }, 'Claude · server'));
      var test = h('button', { class: 'btn', type: 'button', onclick: function () {
        var data = { target: ssh ? 'ssh' : target.value };
        data[key + 'Mode'] = mode.value;
        data[key + 'Address'] = address.value.trim();
        test.disabled = true;
        msg.className = 'conn-msg muted';
        msg.textContent = 'Testing…';
        var id = ++revision;
        api('POST', 'proxy-test', data).then(function (r) {
          if (id !== revision) return;
          msg.className = 'conn-msg ok';
          msg.textContent = r.protocol + (ssh ? ' · SSH banner received' : ' · TLS verified') + ' · ' + r.ms + ' ms';
        }).catch(function (e) {
          if (id !== revision) return;
          msg.className = 'conn-msg err';
          msg.textContent = e.message;
        }).finally(function () { test.disabled = false; });
      } }, 'Test proxy');
      var revision = 0;
      function changed() {
        revision++;
        manual.classList.toggle('hidden', mode.value === 'system');
        msg.textContent = '';
      }
      mode.onchange = target.onchange = address.oninput = changed;
      changed();
      return card(ssh ? 'SSH and sync' : 'AI chats', 'network', enabled, field('Proxy type', mode), manual,
        h('div', { class: 'row', style: 'align-items:flex-end' }, ssh ? null : field('Test destination', target), test), msg);
    }
    var sharedPages = [
      page('Proxy', 'network', 'Connection', S.web ? null : proxyCard('ssh'), proxyCard('ai')),
      page('Claude', 'claude', 'Assistants',
        card('Claude login', 'claude',
          claudeLogin),
        card('Command and permissions', 'terminal',
          h('div', { class: 'row' },
            field('Command', inp('claudeCmd', { class: 'inp mono' })),
            field('Default mode', sel('chatMode', [['default', 'Ask before edits'], ['acceptEdits', 'Auto-accept edits'], ['plan', 'Plan'], ['auto', 'Auto']])))),
        card('Chat limits', 'tasks',
          h('div', { class: 'row' }, field('Budget per chat tree ($, 0 = no limit)', inp('treeBudget', { type: 'number', min: 0, class: 'inp mono', title: 'Chats that start chats stop starting more once their whole tree spent this much' }))),
          h('div', { class: 'row' }, field('Chats one chat may start', inp('chatsMaxKids', { type: 'number', min: 1, max: 200, class: 'inp mono', title: 'Applies to chats started after the change' })))),
        card('Context management', 'box',
          h('div', { class: 'row' }, field('Auto-compact a quiet chat after (min, 0 = off)', inp('autoCompactMin', { type: 'number', min: 0, max: 55, class: 'inp mono', title: 'Claude keeps a chat cached for 1 hour; compacting before that keeps the next message cheap' })),
            field('…when its context is at least (k tokens)', inp('autoCompactK', { type: 'number', min: 10, max: 1000, class: 'inp mono' }))),
          h('div', { class: 'row' }, field('Auto-compact while working at (k tokens, 0 = off)', inp('autoCompactWorkK', { type: 'number', min: 0, max: 1000, class: 'inp mono', title: 'As soon as an answer ends with this much context, the chat is compacted (cheap while cached)' }))))),
      Object.assign(page('Codex', 'codex', 'Assistants',
        card('Server Codex CLI', 'box', codexVersionCard()),
        card('Shared server login', 'codex', codexAdminCard())), { access: claudeLogin.admin }),
      page('AI', 'codex', 'Assistants',
        card('New conversations', 'chat',
          providerField()),
        card('Codex accounts', 'codex',
          servicePanel('codex')),
        window.SWAgents ? card('Other assistants', 'box', SWAgents.rows()) : null),
      page('Appearance', 'star', 'Workspace',
        card('Theme and typography', 'settings',
          appearance()),
        card('Message box', 'chat',
          chk('keepComposer', 'Keep the message box shown', 'A chat no longer hides it a few seconds after you leave the tab.'))),
      page('Terminal', 'terminal', 'Workspace',
        card('Text and editor', 'code',
          h('div', { class: 'row' },
            field('Font size', inp('fontSize', { type: 'number', min: 9, max: 32, class: 'inp mono' })),
            S.web ? null : field('Editor command', inp('editorCmd', { class: 'inp mono' }))),
          chk('copyOnSelect', 'Copy on select'),
          chk('persianView', 'Show the Persian reading view automatically', 'When Persian text appears in a terminal.')),
        card('Session persistence', 'history',
          chk('serverPersist', 'Keep server terminals alive (tmux)', 'Shells survive a dropped connection; reopening attaches to the same one.'))),
      page('Notifications', 'bell', 'Workspace',
        card('Tab alerts and sounds', 'bell',
          chk('bellNotify', S.web ? 'Notification when a tab needs you' : 'Desktop notification when a tab needs you'),
          snd.el),
        card('Container health', 'box',
          chk('dockerWatch', 'Watch the projects’ docker containers', 'Tells you when a container on the server crashes, keeps restarting or turns unhealthy.'))),
      page('Devices', 'network', 'Workspace',
        card('Projects and tabs', 'sync',
          chk('shareDevices', 'Share projects and history', 'Files, Changes and Tasks tabs sync across devices. Chat tabs stay on this device.')),
        S.web ? null : card('Server copy preferences', 'copy',
          h('div', { class: 'row' }, field('Own server copy for this computer', sel('ownCopy', [['never', 'Never — one shared folder'], ['always', 'Always (folder@this-computer)']]))),
          h('div', { class: 'muted', style: 'font-size:12px;margin:-4px 0 8px' }, 'When you add a project another computer syncs. With an own copy, changes go across only with git push / pull (Sync → Computers).'),
          h('div', { class: 'row' }, field('When another computer pushes', sel('copyPull', [['notify', 'Tell me (Pull button)'], ['auto', 'Pull by itself when nothing is changed here'], ['off', 'Nothing']]))))),
      page('Translate', 'translate', 'Workspace',
        card('Translation connections', 'translate',
          tr.el))
    ];
    var sharing = page('Share on your domain', 'network', 'Connection', card('Published ports', 'network', shareRows()));
    var webBody = S.web ? [
      page('Account', 'person', 'Connection',
        card('Signed-in account', 'person',
          h('div', { class: 'svc' }, h('span', null, 'Signed in as ', h('b', { class: 'mono' }, S.server.user + '@' + S.server.host + (String(S.server.port) !== '22' ? ':' + S.server.port : ''))),
            h('button', { class: 'btn sm', onclick: logout }, 'Sign out'))),
        card('Push notifications', 'bell',
          pushRow()),
        card('Access', 'settings',
          accountRows())),
      sharing,
      ...sharedPages,
      page('In the installed app', 'box', 'Application',
        card('Desktop features', 'box',
          h('div', { class: 'app-only' },
            ['Two-way sync of projects with your computer', 'Terminals and run commands on your computer', 'VS Code (local or Remote-SSH)',
              'Port forwarding to localhost', 'Choosing the browser the window opens in', 'Updates, prerequisites, SSH keys'].map(function (t) { return h('div', null, '· ' + t); }),
            h('div', { class: 'muted', style: 'margin-top:6px' }, 'Install it on your computer from github.com/EsmailEmami/simabworkspace.'))))
    ] : null;
    if (!S.web) api('GET', 'connection').then(function (c) {
      cUser.value = c.user; cHost.value = c.host; cPort.value = c.port;
      fillKeys(c.keys, c.key);
      if (brSel.value !== 'custom' || brCmd.value === s.browser) fillBrowsers(c.browsers || []);
      autostart.checked = c.autostart;
      loginStart.checked = !!c.loginStart;
      loginRow.classList.toggle('hidden', !c.loginStartOk);
      daemonState(c.daemon);
      api('GET', 'status?force=1').then(showStatus);
    }).catch(fail);
    var md = openModal({
      title: 'Settings', size: 'settings',
      body: settingsTabs(webBody || [
        page('Server', 'services', 'Connection',
          card('SSH connection', 'services',
            h('div', { class: 'row' }, field('User', cUser), field('Address', cHost), h('div', { style: 'flex:0 0 90px' }, field('SSH port', cPort)))),
          card('Authentication', 'key',
            h('div', { class: 'row', style: 'align-items:flex-end' }, field('SSH key', cKey),
              h('div', { class: 'field', style: 'flex:none;display:flex;gap:6px' },
                h('button', { class: 'btn', onclick: createKey, title: 'Create a new ed25519 key in ~/.ssh' }, 'New key'),
                h('button', { class: 'btn', onclick: saveConn }, 'Save & test'))),
            connMsg, pwRow)),
        page('Sync', 'sync', 'Connection',
          card('Sync service', 'sync',
            h('div', { class: 'svc sync-controls' }, daemonInfo,
              h('button', { class: 'btn sm', onclick: function () { service('pause-all'); } }, 'Pause all'),
              h('button', { class: 'btn sm', onclick: function () { service('resume-all'); } }, 'Resume all'))),
          card('Automatic startup', 'start',
            h('label', { class: 'check' }, autostart, h('span', null, 'Start syncing automatically', h('small', null, 'When a terminal opens on this machine (adds a line to ~/.bashrc).'))),
            loginRow),
          card('Deletion protection', 'shield',
            chk('guardOn', 'Guard against mass deletes', 'Pauses a sync when a folder looks unmounted, nearly empty or loses many files at once.'),
            h('div', { class: 'row' },
              field('Pause if missing (%)', inp('guardDropPct', { type: 'number', min: 1, max: 100, class: 'inp mono' })),
              field('Or missing files (count)', inp('guardDropFiles', { type: 'number', min: 0, class: 'inp mono' }))),
            chk('guardTopDirs', 'Pause when a top folder that held files disappears'),
            field('Tell me when a sync stays paused (min, 0 = off)', inp('guardPausedMin', { type: 'number', min: 0, class: 'inp mono' }))),
          card('Ignored files', 'files',
            (function () {
              function fmtSize(b) { var u = ['B','KB','MB','GB'], i = 0; while (b >= 1024 && i < 3) { b /= 1024; i++; } return (i ? b.toFixed(1) : b) + ' ' + u[i]; }
              var btn = h('button', { class: 'btn', onclick: function () {
                btn.disabled = true; btn.textContent = 'Scanning…';
                api('GET', 'sync/all/ignores-from-gitignore').then(function (r) {
                  btn.disabled = false; btn.textContent = 'Update all from .gitignore';
                  var rows = (r.results || []);
                  var withGit = rows.filter(function (x) { return x.entries && x.entries.length; });
                  var noGit   = rows.filter(function (x) { return !x.entries || !x.entries.length; });
                  var totalBytes = withGit.reduce(function (s, x) { return s + (x.total || 0); }, 0);
                  var totalItems = withGit.reduce(function (s, x) { return s + (x.items || 0); }, 0);
                  var body = h('div');
                  var errBox = h('div', { class: 'add-err hidden' });
                  var list = withGit.map(function (x) {
                    return h('div', { style: 'display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid var(--b2)' },
                      h('span', { class: 'mono', style: 'font-size:12px' }, x.name),
                      h('span', { class: 'muted', style: 'font-size:11.5px' },
                        x.items ? x.items + (x.truncated ? '+' : '') + ' files · ' + fmtSize(x.total) : 'nothing to delete'));
                  });
                  body.replaceChildren(
                    withGit.length ? h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:8px' },
                      withGit.length + ' project' + (withGit.length !== 1 ? 's' : '') + ' have .gitignore'
                      + (totalItems ? ' — ' + totalItems + ' files (' + fmtSize(totalBytes) + ') on the server match and can be deleted' : '')) : null,
                    noGit.length  ? h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:8px' },
                      noGit.length + ' project' + (noGit.length !== 1 ? 's' : '') + ' have no .gitignore — skipped') : null,
                    list.length ? h('div', { style: 'max-height:200px;overflow:auto;margin-bottom:10px' }, list) : null,
                    errBox);
                  function apply(del) {
                    md.close();
                    api('POST', 'sync/all/ignores-from-gitignore', { delete: del }).then(function (res) {
                      var ok = (res.results || []).filter(function (x) { return x.ok; });
                      var freed = ok.reduce(function (s, x) { return s + (x.deleted || 0); }, 0);
                      toast(ok.length + ' project' + (ok.length !== 1 ? 's' : '') + ' updated'
                        + (freed ? ' · ' + freed + ' files deleted' : '')
                        + (noGit.length ? ' · ' + noGit.length + ' skipped' : ''), 'ok', { timeout: 8000 });
                      refreshProjects();
                    }).catch(function (e) { toast(e.message, 'err'); });
                  }
                  var onlyBtn = h('button', { class: 'btn primary', onclick: function () { apply(false); } }, 'Update lists');
                  var delBtn  = h('button', { class: 'btn danger', disabled: !totalItems, onclick: function () { apply(true); } }, 'Update + delete from server');
                  var md = openModal({ title: 'Update from .gitignore', body: body,
                    foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), onlyBtn, delBtn] });
                }).catch(function (e) { btn.disabled = false; btn.textContent = 'Update all from .gitignore'; toast(e.message, 'err'); });
              } }, 'Update all from .gitignore');
              return h('div', { class: 'svc', style: 'margin-top:6px' },
                h('span', { class: 'muted', style: 'font-size:12px' }, 'Replace each project’s Not synced list with its .gitignore patterns.'),
                btn);
            })()),
          card('Other computers', 'network',
            otherPcsRow()),
          card('Server copies', 'copy',
            copiesBox()),
          card('Service controls', 'settings',
            h('div', { class: 'svc' }, h('span', { class: 'muted' }, 'Starting or stopping the service affects all projects immediately.'),
              h('button', { class: 'btn sm', onclick: function () { service('start'); } }, 'Start service'),
              h('button', { class: 'btn sm danger', onclick: function () { service('stop'); } }, 'Stop service')))),
        page('This machine', 'box', 'Connection',
          card('Installed tools', 'terminal',
            prereqBox()),
          card('Launch options', 'start',
            h('div', { class: 'svc', style: 'margin-top:8px' }, h('span', { class: 'muted' }, 'Open this window from your app menu / Start menu — no terminal needed.'),
              h('button', { class: 'btn sm', onclick: function () {
                api('POST', 'shortcut').then(function (d) { toast('Added to: ' + d.where.join(', '), 'ok'); }).catch(fail);
              } }, 'Add shortcut')),
            browserField())),
        sharing,
        ...sharedPages,
        page('Uninstall', 'remove', 'Application',
          card('Remove the installed app', 'remove',
            h('div', { class: 'svc' }, h('span', { class: 'muted' }, 'Stops all syncing (files stay on both sides) and removes settings and this app.'),
              h('button', { class: 'btn sm danger', onclick: uninstallDialog }, 'Uninstall…'))))
      ]),
      foot: [h('span', { class: 'left muted mono' }, 'v' + S.version),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: function () {
          var patch = {};
          snd.save();
          tr.save();
          Object.keys(f).forEach(function (k) {
            var el = f[k];
            if (k === 'persianView') patch[k] = el.checked ? 'auto' : 'off';
            else if (el.type === 'checkbox') patch[k] = el.checked;
            else if (el.type === 'number') patch[k] = el.value.trim() !== '' && isFinite(Number(el.value)) ? Number(el.value) : (k === 'fontSize' ? 13 : s[k]);
            else patch[k] = el.value;
          });
          api('POST', 'settings', patch).then(function (d) {
            S.settings = d.settings;
            applySettings();
            md.close();
            if (S.settings.bellNotify && window.Notification && Notification.permission === 'default') Notification.requestPermission();
          }).catch(fail);
        } }, 'Save')]
    });
    f.persianView.checked = s.persianView === 'auto';
  }


  function applySettings() {
    applyAppearance();
    refreshRunning(); refreshUsage();
    S.tabs.forEach(function (t) { if (t.term) t.term.options.fontSize = S.settings.fontSize; });
    fitAll();
    renderProjects();
  }


  // ------------------------------------------------------------------ this machine: prerequisites
  function prereqBox() {
    var box = h('div', { class: 'prereqs' }, h('div', { class: 'muted' }, 'Checking…'));
    var pw = h('input', { class: 'inp', type: 'password', placeholder: 'Password of this computer (sudo) — used once, not saved', autocomplete: 'off' });
    var pwRow = h('div', { class: 'row hidden', style: 'margin-top:6px' }, pw);
    var wrap = h('div', null, box, pwRow);
    function load() {
      api('GET', 'prereqs').then(function (d) {
        var rows = d.items.map(function (it) {
          var btn = it.ok ? null : h('button', { class: 'btn sm', onclick: function () { install(it.name, btn); } }, 'Install');
          return h('div', { class: 'preq' + (it.ok ? ' ok' : ' miss') },
            h('span', { class: 'pk' }, it.ok ? '✓' : '✗'), h('b', { class: 'mono' }, it.name),
            h('span', { class: 'muted' }, it.ok ? (it.version || 'installed') : it.why + (it.sudo ? ' · needs sudo' : '')), btn);
        });
        rows.push(h('div', { class: 'preq' + (d.docker ? ' ok' : '') },
          h('span', { class: 'pk' }, d.docker ? '✓' : '–'), h('b', { class: 'mono' }, 'docker'),
          h('span', { class: 'muted' }, d.docker ? 'docker compose works' : 'optional — to run projects here' + (d.wsl ? ': Docker Desktop → Settings → Resources → WSL integration' : ': docs.docker.com/engine/install'))));
        box.replaceChildren.apply(box, rows);
        pwRow.classList.toggle('hidden', d.sudoWithoutPassword || d.items.every(function (it) { return it.ok || !it.sudo; }));
      }).catch(function (e) { box.replaceChildren(h('div', { class: 'add-err' }, e.message)); });
    }
    function install(name, btn) {
      btn.disabled = true; btn.textContent = 'Installing…';
      api('POST', 'prereqs/' + name, { password: pw.value }).then(function () {
        toast(name + ' installed', 'ok'); pw.value = ''; load(); refreshStatus(true);
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = 'Install';
        if (e.status === 428) { pwRow.classList.remove('hidden'); pw.focus(); toast('Enter this computer’s password, then press Install again', 'warn'); }
        else fail(e);
      });
    }
    load();
    return wrap;
  }

  function uninstallDialog() {
    var typed = h('input', { class: 'inp mono', placeholder: 'type: uninstall', autocomplete: 'off' });
    var go = h('button', { class: 'btn danger', disabled: true, onclick: function () {
      api('POST', 'uninstall', { confirm: 'uninstall' }).then(function () {
        document.body.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty-inner' },
          h('p', { class: 'empty-title' }, 'Uninstalled'), h('p', { class: 'muted' }, 'Syncing stopped; your files are still on this machine and on the server. You can close this window.'))));
      }).catch(fail);
    } }, 'Uninstall');
    typed.addEventListener('input', function () { go.disabled = typed.value.trim() !== 'uninstall'; });
    var md = openModal({ title: 'Uninstall Simab Workspace', size: 'sm',
      body: [h('div', { style: 'font-size:12.5px;margin-bottom:10px' }, 'Stops syncing every project (files stay on both sides), removes the settings, the window and the simabworkspace command. Mutagen itself stays.'), typed],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
  }

  // ------------------------------------------------------------------ move a synced project
  function moveDialog(p) {
    var local = h('input', { class: 'inp mono', value: p.local || '' });
    var remote = h('input', { class: 'inp mono', value: p.remote || '' });
    var errBox = h('div', { class: 'add-err hidden' });
    var go = h('button', { class: 'btn primary', onclick: function () {
      var nl = local.value.trim(), nr = remote.value.trim();
      if ((!nl || nl === p.local) && (!nr || nr === p.remote)) { errBox.textContent = 'Change at least one folder.'; errBox.classList.remove('hidden'); return; }
      go.disabled = true; go.textContent = 'Moving…'; errBox.classList.add('hidden');
      api('POST', 'move/' + encodeURIComponent(p.name), { local: nl !== p.local ? nl : '', remote: nr !== p.remote ? nr : '' }).then(function () {
        md.close(); toast(p.name + ': folders moved — syncing from the new places', 'ok', { timeout: 7000 }); refreshProjects();
      }).catch(function (e) { go.disabled = false; go.textContent = 'Move'; errBox.textContent = e.message; errBox.classList.remove('hidden'); });
    } }, 'Move');
    var md = openModal({ title: 'Move folders — ' + p.name,
      body: [h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:12px' },
        'Moves the project to new folders and syncs from there. A new folder must not exist yet or be empty. Stop anything running from this project first (e.g. its docker compose) — it keeps pointing at the old folder.'),
        h('div', { class: 'field' }, h('label', null, 'Folder on this machine'), local),
        h('div', { class: 'field' }, h('label', null, 'Folder on the server'), remote), errBox],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), go] });
  }


  function gitSyncOn(p) {
    api('POST', 'git-sync/' + encodeURIComponent(p.name), { on: true }).then(function () {
      toast(p.name + ': syncing the .git folders too — this takes a moment', 'ok', { timeout: 6000 });
      setTimeout(refreshProjects, 4000);
    }).catch(fail);
  }

  // ------------------------------------------------------------------ not synced (ignores)
  // the restarted sync has no history: every file that differs is a conflict, unless one side wins the first round
  var WINNERS = [['', 'Ask me for each file (safe)'], ['local', 'This computer’s version wins'], ['server', 'The server’s version wins']];
  function winnerSelect() {
    return h('select', { class: 'inp' }, WINNERS.map(function (w) { return h('option', { value: w[0] }, w[1]); }));
  }
  function ignoresDialog(p) {
    var ta = h('textarea', { class: 'inp mono', rows: 10, spellcheck: 'false', placeholder: 'node_modules\n/dist\n*.log' });
    var winSel = winnerSelect(), sharedBox = h('div');
    var errBox = h('div', { class: 'add-err' });
    var defaults = [], current = [], step = 1, found = null, boxes = {};
    function listOf() { return ta.value.split(/[\n,]/).map(function (x) { return x.trim(); }).filter(Boolean); }
    function size(b) { var u = ['B', 'KB', 'MB', 'GB'], i = 0; while (b >= 1024 && i < 3) { b /= 1024; i++; } return (i ? b.toFixed(1) : b) + ' ' + u[i]; }
    function busy(on, label) { save.disabled = on; save.textContent = label; }
    function send(list) {
      var del = {};
      ['server', 'local'].forEach(function (w) { if (boxes[w] && boxes[w].checked) del[w] = found[w].items.map(function (x) { return x.path; }); });
      busy(true, winSel.value ? 'Syncing…' : 'Saving…'); errBox.textContent = '';
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/ignores', { ignores: list, delete: del, winner: winSel.value }).then(function (r) {
        md.close();
        var bits = [], errs = [];
        Object.keys(r.deleted || {}).forEach(function (w) {
          var d = r.deleted[w];
          bits.push('deleted ' + d.deleted + (w === 'server' ? ' on the server' : ' on this machine'));
          errs = errs.concat(d.errors || []);
        });
        toast(p.name + ': not synced — ' + (list.join(', ') || 'nothing') + (bits.length ? ' · ' + bits.join(', ') : ''), errs.length ? 'err' : 'ok', { timeout: 8000 });
        if (errs.length) toast('Could not delete: ' + errs.slice(0, 3).join('; '), 'err', { timeout: 10000 });
        refreshProjects();
      }).catch(function (e) { busy(false, step === 2 ? label2() : 'Save'); errBox.textContent = e.message; });
    }
    function label2() { return (boxes.server && boxes.server.checked) || (boxes.local && boxes.local.checked) ? 'Save and delete' : 'Save'; }
    function side(w, title) {
      var f = found[w] || { items: [] };
      if (f.error) return h('div', { class: 'ign-side' }, h('div', { class: 'sec' }, title), h('div', { class: 'add-err' }, f.error));
      if (!f.items.length) return h('div', { class: 'ign-side' }, h('div', { class: 'sec' }, title), h('div', { class: 'muted' }, 'Nothing there'));
      var cb = boxes[w] = h('input', { type: 'checkbox', onchange: function () { save.textContent = label2(); save.className = 'btn primary' + (label2() === 'Save' ? '' : ' danger'); } });
      return h('div', { class: 'ign-side' },
        h('div', { class: 'sec' }, title + ' — ' + f.items.length + (f.truncated ? '+' : '') + ' found · ' + size(f.total)),
        h('div', { class: 'ign-list mono' }, f.items.slice(0, 30).map(function (x) {
          return h('div', null, x.path + (x.dir ? '/' : ''), h('span', { class: 'muted' }, '  ' + size(x.size)));
        }), f.items.length > 30 ? h('div', { class: 'muted' }, '… and ' + (f.items.length - 30) + ' more') : null),
        h('label', { class: 'check', style: 'margin:8px 0 0' }, cb, 'Delete them ' + (w === 'server' ? 'on the server' : 'on this machine')));
    }
    var body = h('div');
    var first = [h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:10px' },
        'Folders and files never copied between this machine and the server. One per line: ',
        h('span', { class: 'mono' }, 'node_modules'), ' anywhere, ', h('span', { class: 'mono' }, '/dist'), ' only at the top, ',
        h('span', { class: 'mono' }, '*.log'), ' by name.'),
      ta,
      h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Saving restarts this project’s sync. Copies made before stay unless you delete them in the next step.'),
      h('label', { class: 'field', style: 'margin-top:10px' }, h('span', null, 'A file that differs on the two sides'), winSel),
      sharedBox];
    body.replaceChildren.apply(body, first.concat([errBox]));
    var save = h('button', { class: 'btn primary', disabled: true, onclick: function () {
      var list = listOf();
      if (step === 2) return send(list);
      var added = list.filter(function (x) { return current.indexOf(x) < 0; });
      if (!added.length) return send(list);
      busy(true, 'Looking…'); errBox.textContent = '';
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/ignores/preview', { ignores: list }).then(function (r) {
        found = r; boxes = {};
        var any = ['server', 'local'].some(function (w) { return r[w] && (r[w].items.length || r[w].error); });
        if (!any) return send(list);
        step = 2;
        back.classList.remove('hidden'); addDef.classList.add('hidden'); addGit.classList.add('hidden');
        body.replaceChildren(
          h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:6px' }, 'Copies of the new entries (' + r.added.join(', ') + ') that are already there:'),
          side('server', 'On the server'), side('local', 'On this machine'),
          h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Deleting is for good. Leave a side unticked if something there still needs them (docker, a build). The sync is changed first, so a deletion is never copied to the other side.'),
          errBox);
        busy(false, 'Save');
      }).catch(function (e) { busy(false, 'Save'); errBox.textContent = e.message; });
    } }, 'Save');
    var addDef = h('button', { class: 'btn', disabled: true, onclick: function () {
      var have = listOf();
      defaults.forEach(function (x) { if (have.indexOf(x) < 0) have.push(x); });
      ta.value = have.join('\n');
    } }, 'Add defaults');
    // every .gitignore in the project (nested repos too) → its entries, from the project root
    var addGit = h('button', { class: 'btn', disabled: true, onclick: function () {
      addGit.disabled = true; errBox.textContent = '';
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/ignores/gitignore', { ignores: listOf() }).then(function (r) {
        addGit.disabled = false;
        var have = listOf(), n = 0;
        (r.entries || []).forEach(function (x) { if (have.indexOf(x) < 0) { have.push(x); n++; } });
        ta.value = have.join('\n');
        var files = r.files || [];
        toast(files.length ? 'Added ' + n + ' from ' + files.join(', ') : 'No .gitignore in this project', files.length ? 'ok' : '');
      }).catch(function (e) { addGit.disabled = false; errBox.textContent = e.message; });
    } }, 'Add from .gitignore');
    var back = h('button', { class: 'btn hidden', onclick: function () {
      step = 1; boxes = {}; back.classList.add('hidden'); addDef.classList.remove('hidden'); addGit.classList.remove('hidden');
      save.className = 'btn primary'; busy(false, 'Save'); errBox.textContent = '';
      body.replaceChildren.apply(body, first.concat([errBox]));
    } }, 'Back');
    var md = openModal({ title: 'Not synced — ' + p.name, body: body,
      foot: [addDef, addGit, back, h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), save] });
    api('GET', 'sync/' + encodeURIComponent(p.name) + '/details').then(function (d) {
      current = d.ignores || [];
      ta.value = current.join('\n');
      defaults = d.defaultIgnores || [];
      save.disabled = false; addDef.disabled = !defaults.length; addGit.disabled = false;
      var sh = d.sharedIgnores;
      if (sh && sh.slice().sort().join('\n') !== current.slice().sort().join('\n'))
        sharedBox.replaceChildren(h('div', { class: 'muted', style: 'font-size:12px;margin-top:8px' }, 'Your other computer skips: ',
          h('span', { class: 'mono' }, sh.join(', ') || 'nothing'), ' ',
          h('a', { href: '#', onclick: function (e) { e.preventDefault(); ta.value = sh.join('\n'); } }, 'Use this list')));
    }).catch(function (e) { errBox.textContent = e.message; });
  }

  // ------------------------------------------------------------------ sync details + conflicts
  // Live: what is coming to this computer (↓) and going to the server (↑), asked every second while open
  var ARROW = { down: '↓', up: '↑' }, DIRS = { down: 'to this computer', up: 'to the server' };
  function syncActivity(p) {
    var head = h('div', { class: 'sact-head' }), nowBox = h('div', { class: 'sact-now' }), list = h('div', { class: 'sact-list mono' });
    var md = openModal({ title: 'Sync activity — ' + p.name, size: 'wide', body: [head, nowBox, h('div', { class: 'sact-k' }, 'Last files'), list],
      foot: [h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')],
      onclose: function () { clearInterval(timer); } });
    var timer = setInterval(load, 1000), busy = false;
    function row(x) {
      return h('div', { class: 'sact-row ' + x.dir, title: x.path }, h('b', null, ARROW[x.dir] || '·'), h('span', { class: 'p' }, x.path || '…'),
        x.size ? h('small', null, (x.got != null && x.got < x.size ? fmtBytes(x.got) + ' / ' : '') + fmtBytes(x.size)) : null);
    }
    function load() {
      if (busy) return;
      busy = true;
      api('GET', 'sync/' + encodeURIComponent(p.name) + '/activity').then(function (d) {
        busy = false;
        head.replaceChildren.apply(head, [h('span', { class: 'st' }, d.status || ''),
          d.progress ? h('div', { class: 'sbar' }, h('i', { style: 'width:' + d.progress.percent + '%' }), h('span', null, progressLabel(d.progress))) : null,
          d.conflicts ? h('span', { class: 'gb conflict' }, '⇅' + d.conflicts + ' conflicts') : null,
          d.error ? h('div', { class: 'add-err' }, d.error) : null].filter(Boolean));
        nowBox.replaceChildren.apply(nowBox, d.now && d.now.length
          ? d.now.map(function (x) { return h('div', null, h('div', { class: 'sact-k' }, 'Now ' + (DIRS[x.dir] || '') + (x.totalFiles ? ' · ' + x.files + ' / ' + x.totalFiles + ' files' : '')), row(x)); })
          : [h('div', { class: 'muted' }, 'Nothing moving right now.')]);
        var rows = (d.recent || []).map(row);
        (d.problems || []).forEach(function (q) { rows.unshift(h('div', { class: 'sact-row err', title: q.error }, h('b', null, '!'), h('span', { class: 'p' }, q.where + ': ' + q.path + ' — ' + q.error))); });
        list.replaceChildren.apply(list, rows.length ? rows : [h('div', { class: 'muted' }, 'Nothing seen yet — files show here while they move.')]);
      }).catch(function (e) { busy = false; nowBox.replaceChildren(h('div', { class: 'add-err' }, e.message)); clearInterval(timer); });
    }
    load();
  }

  function gitSyncToggle(p, done) {
    var on = !(p.sync && p.sync.git !== false);
    confirmDlg(on ? 'Sync the .git folders of “' + p.name + '” too? Git then works the same on both sides. (Do not run git on both sides at the same moment.)'
      : 'Stop syncing the .git folders of “' + p.name + '”? Each side then keeps its own git history.', on ? 'Sync .git' : 'Stop', !on).then(function (ok) {
      if (ok) api('POST', 'git-sync/' + encodeURIComponent(p.name), { on: on }).then(function () {
        toast('Updating sync settings — this takes a moment', 'ok'); setTimeout(function () { refreshProjects(); if (done) done(); }, 4000);
      }).catch(fail);
    });
  }
  function stopSyncing(p, done) {
    confirmDlg('Stop syncing “' + p.name + '”? Files stay on both sides; they just stop syncing. It stays in the list as a server project.', 'Stop syncing', true).then(function (ok) {
      if (ok) api('POST', 'sync/' + encodeURIComponent(p.name) + '/stop').then(function () { toast(p.name + ': sync stopped', 'ok'); refreshProjects(); if (done) done(); }).catch(fail);
    });
  }

  // the one Sync window of a project, in tabs: Overview · Conflicts · What syncs · Where
  function syncDetails(p) {
    var TABS = ['Overview', 'Computers', 'Conflicts', 'What syncs', 'Where'];
    var CT = 1, CF = 2, WS = 3, WH = 4;          // tab indexes
    var tabBtns = TABS.map(function (t, i) { return h('button', { class: 'sy-tab', onclick: function () { show(i, true); } }, h('span', null, t), h('span', { class: 'sy-n hidden' })); });
    var panes = TABS.map(function () { return h('div', { class: 'sy-pane hidden' }, h('div', { class: 'muted' }, 'Loading…')); });
    var cur = -1, chosen = false;
    function show(i, byHand) {
      cur = i; if (byHand) chosen = true;
      tabBtns.forEach(function (b, j) { b.classList.toggle('active', j === i); });
      panes.forEach(function (x, j) { x.classList.toggle('hidden', j !== i); });
    }
    show(0);
    var syncNowBtn = h('button', { class: 'btn', onclick: function () { syncAction(p, 'flush'); setTimeout(load, 1500); } }, 'Sync now');
    var reconnectBtn = h('button', { class: 'btn hidden', onclick: function () { syncAction(p, 'resume'); setTimeout(load, 2000); } }, 'Reconnect');
    var md = openModal({ title: 'Sync — ' + p.name, size: 'wide sy-modal', body: [h('div', { class: 'sy-tabs' }, tabBtns), h('div', { class: 'sy-body' }, panes)],
      foot: [syncNowBtn, reconnectBtn, h('button', { class: 'btn', onclick: function () { syncActivity(p); } }, 'Live activity'), h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')],
      onclose: function () { closed = true; clearInterval(liveTimer); } });
    var closed = false, liveTimer = null;
    function away(fn) { return function () { md.close(); fn(); }; }
    function btn(label, fn, cls, title) { return h('button', { class: 'btn sm' + (cls ? ' ' + cls : ''), title: title || '', onclick: fn }, label); }
    // one option: what it is, one line why, its button on the right
    function opt(title, text, button, cls) {
      return h('div', { class: 'sy-opt' + (cls ? ' ' + cls : '') }, h('div', { class: 'sy-opt-t' }, h('b', null, title), h('span', null, text)), button);
    }
    function resolve(c, keep, b) {
      b.disabled = true;
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/resolve', { path: c.path, keep: keep }).then(function () {
        toast(c.path + ': kept the ' + (keep === 'local' ? 'local' : 'server') + ' version', 'ok');
        setTimeout(load, 1500);
      }).catch(function (e) { b.disabled = false; fail(e); });
    }
    // the sync restarted with the same list: one side wins every conflict (first round), or two-way-safe again
    function recreate(d, winner, b) {
      var what = winner ? (winner === 'local' ? 'this computer’s' : 'the server’s') + ' version wins every conflict' : 'back to two-way-safe';
      if (winner && !confirm(p.name + ': ' + what + ' — the other side’s version of each conflicting file is overwritten. Go on?')) return;
      b.disabled = true; b.textContent = 'Syncing…';
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/ignores', { ignores: d.ignores || [], winner: winner, force: true }).then(function () {
        toast(p.name + ': ' + what, 'ok', { timeout: 8000 }); refreshProjects(); load();
      }).catch(function (e) { b.disabled = false; fail(e); load(); });
    }
    function change(list) {
      if (!list.length) return h('span', { class: 'muted' }, 'unchanged');
      return list.slice(0, 3).map(function (c) { return h('div', { class: 'mono' }, (c.path && list.length > 1 ? c.path + ': ' : '') + c.was + ' → ' + c.now); });
    }
    function overview(d, q) {
      var isErr = d.state === 'err', sy = q.sync || {};
      var out = [];
      if (d.guard) out.push(h('div', { class: 'sy-alert err' }, h('div', null, 'Paused by the sync guard: ' + d.guard.reason),
        h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: function (ev) { guardRecheck(d, ev.currentTarget, load); } }, 'Check again'),
          h('button', { class: 'btn sm', onclick: function () { guardApprove(d, load); } }, 'Resume anyway…'))));
      if (d.mode === 'two-way-resolved') out.push(h('div', { class: 'sy-alert warn' }, h('div', null, 'One side wins every conflict now (two-way-resolved).'),
        h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: function (ev) { recreate(d, '', ev.currentTarget); } }, 'Back to two-way-safe'))));
      var nconf = d.conflicts.length + (d.moreConflicts || 0);
      out.push(h('div', { class: 'sy-hero ' + (d.state || '') },
        h('span', { class: 'sy-dot' }),
        h('div', { class: 'sy-hero-t' }, h('b', null, d.label), h('span', null, (d.paused ? 'paused' : d.status) + ' · ' + plural(d.cycles || 0, 'cycle') +
          (nconf ? ' · ' : ''), nconf ? h('a', { href: '#', onclick: function (e) { e.preventDefault(); show(CF, true); } }, plural(nconf, 'conflict')) : null)),
        sy.paused || d.paused ? btn('Resume sync', function (ev) { runAction('resume', ev.currentTarget); }, 'primary')
          : btn('Pause sync', function (ev) { runAction('pause', ev.currentTarget); })));
      if (actionMsg) out.splice(d.guard ? 1 : 0, 0, h('div', { class: 'sy-alert ' + actionMsg[0] }, h('div', null, actionMsg[1]),
        actionMsg[0] === 'err' ? h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: function () { syncActivity(p); } }, 'Live activity')) : null));
      if (d.progress) out.push(h('div', { class: 'sbar', style: 'margin:0 0 12px' }, h('i', { style: 'width:' + d.progress.percent + '%' }), h('span', null, progressLabel(d.progress))));
      out.push(h('div', { class: 'sy-sides' },
        h('div', { class: 'sy-side' }, h('span', { class: 'sy-cap' }, '⌂ This computer'), h('div', { class: 'mono' }, d.local)),
        h('div', { class: 'sy-arrow' }, '⇄'),
        h('div', { class: 'sy-side' }, h('span', { class: 'sy-cap' }, '☁ Server · ' + d.server), h('div', { class: 'mono' }, d.remote))));
      if (d.error) out.push(h('div', { class: 'sy-alert err' }, 'Last error: ' + d.error));
      out.push(compSummary);
      if (isErr) out.push(h('div', { class: 'muted', style: 'font-size:12px' }, 'Click Reconnect (below) to restore the sync after a network outage.'));
      return out;
    }
    function conflictsPane(d) {
      var nconf = d.conflicts.length + (d.moreConflicts || 0);
      if (!nconf) return [h('div', { class: 'sy-empty' }, h('div', { class: 'sy-big ok' }, '✓'), 'No conflicts — nothing changed on both sides.')];
      var out = [h('div', { class: 'sy-bar' },
        h('div', { class: 'muted' }, plural(nconf, 'conflict') + ' — the same file changed on both sides. Nothing was overwritten; the version you keep is copied over the other.' +
          (d.moreConflicts ? ' Mutagen lists ' + d.conflicts.length + '; the rest appear as these are solved.' : '')),
        h('div', { class: 'sy-acts' },
          h('button', { class: 'btn sm', onclick: function (ev) { recreate(d, 'local', ev.currentTarget); } }, 'This computer wins all'),
          h('button', { class: 'btn sm', onclick: function (ev) { recreate(d, 'server', ev.currentTarget); } }, 'The server wins all')))];
      out.push(h('div', { class: 'conflicts' }, d.conflicts.map(function (c) {
        var b1 = h('button', { class: 'btn sm', onclick: function () { resolve(c, 'local', b1); } }, 'Keep this machine’s');
        var b2 = h('button', { class: 'btn sm', onclick: function () { resolve(c, 'server', b2); } }, 'Keep the server’s');
        return h('div', { class: 'conf' },
          h('div', { class: 'conf-top' }, h('span', { class: 'cpath mono' }, c.path || '(project root)'),
            h('span', { class: 'cacts' }, b1, b2, h('button', { class: 'btn sm', title: 'Open in VS Code', onclick: function () { openCode(p); } }, 'VS Code'))),
          h('div', { class: 'csides' }, h('div', null, h('b', null, 'this machine'), change(c.local)), h('div', null, h('b', null, 'server'), change(c.server))));
      })));
      return out;
    }
    function whatPane(d, q) {
      var sy = q.sync || {}, ig = d.ignores || [], sh = d.sharedIgnores;
      var out = [h('div', { class: 'sy-card' },
        h('div', { class: 'sy-card-h' }, h('b', null, 'Not synced'), h('span', { class: 'muted' }, ig.length + (ig.length === 1 ? ' entry' : ' entries')),
          h('span', { class: 'grow' }), h('a', { href: '#', class: 'ign-edit btn sm', onclick: function (e) { e.preventDefault(); md.close(); ignoresDialog(q); } }, 'Edit…')),
        h('div', { class: 'sy-chips' }, ig.length ? ig.map(function (x) { return h('span', { class: 'sy-chip mono' }, x); }) : h('span', { class: 'muted' }, 'Everything syncs')))];
      if (sh && sh.slice().sort().join('\n') !== ig.slice().sort().join('\n')) out.push(h('div', { class: 'sy-alert warn' },
        h('div', null, 'Your other computer skips a different list: ', h('span', { class: 'mono' }, sh.join(', ') || 'nothing')),
        h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: away(function () { ignoresDialog(q); }) }, 'Compare…'))));
      out.push(syncModeRow(d));
      out.push(opt('.git folders', d.git ? 'Synced — git works the same on both sides.' : 'Not synced — git runs on the server only.',
        btn(sy.git === false || !d.git ? 'Sync .git folders too' : 'Stop syncing .git folders', function () { gitSyncToggle(q, load); })));
      return out;
    }
    function wherePane(q) {
      var out = [];
      if (!q.copyOf && (q.pcs || []).length > 1) out.push(opt('Own copy on the server', 'This computer gets its own server folder; your other computer gets its changes only through git.',
        btn('Own copy on the server…', away(function () { ownCopyDialog(q, true); }))));
      if (q.copyOf) out.push(opt('Own copy on the server', 'This computer syncs with its own server folder (' + q.remote + ').',
        btn('Back to the shared folder…', away(function () { ownCopyDialog(q, false); }))));
      out.push(opt('Move folders', 'Put the folder on this computer or on the server somewhere else.', btn('Move folders…', away(function () { moveDialog(q); }))));
      if (canMakeLocal(q)) out.push(opt('Local only', 'Use this folder without syncing or mounting it on the server.',
        btn('Switch to Local only…', function () { makeLocal(q, function () { md.close(); }); })));
      out.push(h('div', { class: 'sy-danger-h' }, 'Danger zone'));
      out.push(opt('Stop syncing', 'Files stay on both sides; the project stays in the list as a server project.',
        btn('Stop syncing…', function () { stopSyncing(q, function () { md.close(); }); }, 'danger'), 'danger'));
      return out;
    }
    // Resume / Pause from this window: the answer stays here (a toast is easy to miss), and a Resume that
    // leaves it paused says so with mutagen's own reason
    var actionMsg = null, wantResume = 0;
    function runAction(action, b) {
      if (b) { b.disabled = true; b.textContent = action === 'resume' ? 'Resuming…' : 'Pausing…'; }
      actionMsg = null;
      api('POST', 'sync/' + encodeURIComponent(p.name) + '/' + action).then(function () {
        wantResume = action === 'resume' ? Date.now() : 0;
        setTimeout(refreshProjects, 600);
        setTimeout(load, 1500); setTimeout(load, 5000);
      }).catch(function (e) {
        actionMsg = ['err', (action === 'resume' ? 'Could not resume: ' : 'Could not pause: ') + e.message];
        load(); refreshProjects();
      });
    }
    function syncModeRow(d) {
      var MODES = [
        { v: 'two-way',        label: 'Two-way (default)' },
        { v: 'local-primary',  label: 'Local primary — this machine wins conflicts' },
        { v: 'server-primary', label: 'Server primary — server wins conflicts' }
      ];
      var cur = d.mode && /resolved/i.test(d.mode) ? (/alpha/i.test(d.conflictMode) ? 'local-primary' : 'server-primary') : 'two-way';
      var opts = MODES.map(function (m) { return h('option', { value: m.v, selected: m.v === cur }, m.label); });
      var sel = h('select', { class: 'inl-sel', onchange: function () {
        var want = sel.value;
        sel.disabled = true;
        api('POST', 'sync/' + encodeURIComponent(p.name) + '/mode', { mode: want }).then(function () {
          toast(p.name + ': sync mode → ' + want, 'ok');
          setTimeout(load, 1500);
        }).catch(function (e) { sel.disabled = false; fail(e); });
      } }, opts);
      return opt('Sync mode', 'Who wins when the same file changed on both sides.', sel);
    }
    // auto (every 2 s): a pane is drawn again only when its data changed and nobody is typing or choosing in it
    var paneKeys = {}, detSeq = 0, detBusy = false;
    function put(i, key, auto, make) {
      key = JSON.stringify(key);
      var a = document.activeElement;
      if (auto && (paneKeys[i] === key || (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && panes[i].contains(a)))) return;
      paneKeys[i] = key;
      panes[i].replaceChildren.apply(panes[i], make());
    }
    function load() { loadDetails(false); }
    function loadDetails(auto) {
      if (closed || (auto && detBusy)) return;
      var seq = ++detSeq;
      detBusy = true;
      api('GET', 'sync/' + encodeURIComponent(p.name) + '/details').then(function (d) {
        if (seq !== detSeq || closed) return;
        detBusy = false;
        if (wantResume && !d.paused) { wantResume = 0; actionMsg = ['ok', 'Resumed — ' + d.label]; }
        else if (wantResume && d.paused && Date.now() - wantResume > 4000 && !d.guard)
          actionMsg = ['err', 'Still paused after Resume' + (d.error ? ' — mutagen says: ' + d.error : ' — mutagen gave no reason. Press Resume again, or open Live activity.')];
        var q = project(p.name) || p;
        var isErr = d.state === 'err';
        syncNowBtn.classList.toggle('hidden', isErr);
        reconnectBtn.classList.toggle('hidden', !isErr);
        var nconf = d.conflicts.length + (d.moreConflicts || 0);
        put(0, [d, q.sync, actionMsg], auto, function () { return overview(d, q); });
        put(CF, [d.conflicts, d.moreConflicts, d.mode, d.guard, d.state, d.paused], auto, function () { return conflictsPane(d); });
        put(WS, [d.ignores, d.git, d.mode, d.conflictMode, d.sharedIgnores, d.guard, q.sync && q.sync.git], auto, function () { return whatPane(d, q); });
        put(WH, [q.remote, q.local, q.copyOf, q.pcs], auto, function () { return wherePane(q); });
        var n = tabBtns[CF].lastChild;
        n.textContent = nconf ? String(nconf) : ''; n.classList.toggle('hidden', !nconf);
        if (!chosen && !auto) show(nconf && !d.guard ? CF : 0);
      }).catch(function (e) {
        if (seq !== detSeq || closed) return;
        detBusy = false;
        if (auto || (job && job.running)) return;          // while the sync switches there is none for a moment
        paneKeys = {};
        panes[0].replaceChildren(h('div', { class: 'add-err' }, e.message)); show(0); });
    }
    panes[WH].replaceChildren.apply(panes[WH], wherePane(project(p.name) || p));
    // Computers: the shared server folder and every computer's own copy, side by side with their git state
    var compSummary = h('div', { class: 'sy-csum' });
    function agoS(t) { return t ? ago(new Date(t * 1000).toISOString()) + ' ago' : ''; }
    function folderName(f) {
      var me = f.who.filter(function (w) { return w.here; })[0];
      return f.mine ? 'This computer' + (me && !me.web ? ' (' + me.name + ')' : me && me.web ? ' (web)' : '') : f.copy ? '⚒ ' + ((f.who[0] && f.who[0].name) || f.copy) : 'Shared folder';
    }
    // what is not the same between a copy and mine, in words; [] = same
    function compDiffs(f, mineF) {
      var out = [], nm = folderName(f);
      f.repos.forEach(function (r) {
        var rn = r.repo === '.' ? '' : r.repo + ': ';
        var m = mineF && mineF.repos.filter(function (x) { return x.repo === r.repo; })[0];
        if (r.dirty) out.push(['warn', nm + ' — ' + rn + plural(r.dirty, 'file') + ' not committed']);
        if (r.ahead) out.push(['warn', nm + ' — ' + rn + plural(r.ahead, 'commit') + ' not pushed']);
        if (!f.mine && m && m.head && r.head && m.head !== r.head && !r.ahead && !r.dirty)
          out.push(['info', nm + ' — ' + rn + 'on another commit (' + r.head.slice(0, 7) + ' · ' + r.subject + ')']);
        if (f.mine && r.behind) out.push(['info', 'Here — ' + rn + plural(r.behind, 'new commit') + ' to pull']);
      });
      return out;
    }
    function compBadges(r, m) {
      var b = [];
      if (m && !m.isMine && m.head && r.head) b.push(m.head === r.head ? h('span', { class: 'gb clean' }, '= here') : h('span', { class: 'gb behind', title: 'not the commit you have here' }, '≠ here'));
      if (r.dirty) b.push(h('span', { class: 'gb changes', title: plural(r.dirty, 'file') + ' not committed' }, '✎' + r.dirty));
      if (r.ahead) b.push(h('span', { class: 'gb ahead', title: plural(r.ahead, 'commit') + ' not pushed' }, '↑' + r.ahead));
      if (r.behind) b.push(h('span', { class: 'gb behind', title: plural(r.behind, 'commit') + ' to pull' }, '↓' + r.behind));
      if (r.ahead == null) b.push(h('span', { class: 'gb', title: 'no upstream branch' }, 'no upstream'));
      return h('span', { class: 'gbs' }, b);
    }
    function computersPane(c) {
      var mineF = c.folders.filter(function (f) { return f.mine; })[0];
      var issues = [];
      c.folders.forEach(function (f) { issues = issues.concat(compDiffs(f, mineF)); });
      var others = c.folders.length - 1;
      var head = !others ? h('div', { class: 'sy-alert' }, 'Only this computer works on this project on the server.')
        : !issues.length ? h('div', { class: 'sy-alert ok' }, '✓ Every copy is on the same commit and nothing is waiting to be committed or pushed.')
        : h('div', { class: 'sy-alert warn' }, h('div', null, h('b', null, 'Not the same everywhere'),
            h('ul', { class: 'sy-issues' }, issues.map(function (x) { return h('li', { class: x[0] }, x[1]); })),
            h('div', { class: 'muted', style: 'font-size:12px' }, 'Copies meet only through git: commit + push where the work is, then pull on the others.')),
          h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: away(function () { gitDialog(project(p.name) || p); }) }, 'Git here…')));
      // one click: that copy's committed work here (push there, pull here) — or mine to it
      function bring(from, to, label, b) {
        b.disabled = true; b.textContent = 'Working…'; acting++;
        api('POST', 'sync/' + encodeURIComponent(p.name) + '/bring', { from: from, to: to }).then(function (r) {
          acting--;
          var bad = (r.repos || []).filter(function (x) { return !x.ok; });
          if (bad.length) toast(bad.map(function (x) { return x.why; }).join('\n'), 'warn', { timeout: 12000 });
          else toast(label + ' — done', 'ok');
          loadComputers(); refreshProjects();
        }).catch(function (e) { acting--; fail(e); loadComputers(); });
      }
      // one button: my whole copy into the shared folder, checked, the sync switched, then the copy put aside.
      // On a copy that was moved but kept (a conflict, an open chat…): only the last steps
      function mergeBtn(f) {
        var q = project(p.name) || p, fin = f.merged && f.copy && !f.mine && !q.copyOf;
        if (q.source !== 'mutagen' || !fin && (f.copy || f.mine || !mineF || !mineF.copy || !q.copyOf)) return null;
        var running = job && job.running;
        var text = running ? 'Working… keep the app open' : fin ? 'Finish: remove this copy' : 'Move everything to the shared folder…';
        var b = h('button', { class: 'btn sm primary', disabled: !!running, onclick: function () {
          confirmDlg(fin ? 'Check ' + f.folder + ' again and remove it? Its chats move too. The removed copy is kept in ~/.cache/simabworkspace/removed-copies on the server.'
            : 'Move everything from ' + mineF.folder + ' to ' + f.folder + ' and use only that folder? Files (also not committed), git and Claude chats move; no commit or push is made. '
              + 'It checks first and stops if something is wrong. Outside git, the newer file wins and replaced files are backed up. '
              + 'Not synced files do not move. At the end the old copy moves to “Old copies and backups” in this tab, where you can delete it. '
              + 'Close its chats and terminals first. Other computers on the shared folder get these changes at once.',
          fin ? 'Remove' : 'Move').then(function (ok) {
            if (!ok) return;
            b.disabled = true; b.textContent = 'Working… keep the app open';
            setTimeout(live, 300);
            mergeCopyApi(p.name, fin ? { finish: f.copy } : {}).then(function (r) {
              if (!r) { live(); b.disabled = false; b.textContent = text; return; }
              if (r.removed) toast('One folder now: ' + r.remote + '. The old copy and backup are listed below: delete them when you are sure.'
                + (r.newer.length ? '\nNewer in the shared folder, kept: ' + r.newer.slice(0, 5).join(', ') + (r.newer.length > 5 ? ' +' + (r.newer.length - 5) : '') : ''), 'ok', { timeout: 15000 });
              else toast('This computer uses ' + r.remote + ' now, but the old copy was kept: ' + r.why
                + '\nThen press “Finish: remove this copy”.', 'warn', { sticky: true });
              live(); loadComputers(); loadKept(); refreshProjects();
            }).catch(function (e) { toast(e.message, 'err', { sticky: true }); live(); loadComputers(); loadKept(); refreshProjects(); });
          });
        } }, text);
        return h('div', { class: 'sy-acts' }, b);
      }
      function moveBtns(f) {
        if (f.mine || !mineF || !f.repos.length) return null;
        var nm = folderName(f).replace(/^⚒ /, '');
        var theirsAhead = f.repos.some(function (r) { return r.ahead; });
        var differ = f.repos.some(function (r) { var m = mineF.repos.filter(function (x) { return x.repo === r.repo; })[0]; return r.ahead || (m && m.head !== r.head); });
        var myAhead = mineF.repos.some(function (r) { return r.ahead; });
        var dirtyThere = f.repos.some(function (r) { return r.dirty; }), dirtyHere = mineF.repos.some(function (r) { return r.dirty; });
        var why = [];
        if (dirtyHere) why.push('Commit the changed files here first.');
        if (dirtyThere) why.push('Commit the changed files in ' + nm + ' first.');
        var note = why.length ? h('div', { class: 'muted sy-why', style: 'font-size:12px' }, why.join(' ')) : null;
        if (!differ && !myAhead) return null;
        var b1 = h('button', { class: 'btn sm' + (theirsAhead ? ' primary' : ''), disabled: dirtyThere, title: dirtyThere ? nm + ' has files not committed — commit them there first'
          : 'Push ' + nm + '’s commits and pull them here (all on the server)', onclick: function () { bring(f.copy, mineF.copy, nm + '’s work is here', b1); } }, '↓ Bring ' + nm + '’s work here');
        var b2 = h('button', { class: 'btn sm', disabled: dirtyHere, title: dirtyHere ? 'Files not committed here — commit them first'
          : 'Push my commits and pull them into ' + nm + '’s copy', onclick: function () { bring(mineF.copy, f.copy, 'Your work is in ' + nm, b2); } }, '↑ Send my work to ' + nm);
        return h('div', null, h('div', { class: 'sy-acts' }, b1, b2), note);
      }
      var crowd = c.folders.filter(function (f) { return f.who.filter(function (w) { return w.online && !w.web; }).length > 1; })[0];
      var crowdNote = crowd && crowd.mine && !(project(p.name) || p).copyOf ? h('div', { class: 'sy-alert warn' },
        h('div', null, crowd.who.filter(function (w) { return w.online && !w.web; }).map(function (w) { return w.here ? 'This computer' : w.name; }).join(' and ') +
          ' sync the same server folder right now — files of both mix. Give this computer its own copy?'),
        h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: away(function () { ownCopyDialog(project(p.name) || p, true); }) }, 'Own copy on the server…'))) : null;
      // an old computer's copy nobody works in for 30 days, everything pushed: put it aside (kept in the server's cache)
      function staleBtn(f) {
        var month = Date.now() / 1000 - 30 * 86400;
        if (f.mine || !f.copy || f.merged || f.who.some(function (w) { return w.online || (w.seen || 0) > month; })) return null;
        var clean = f.repos.every(function (r) { return !r.dirty && r.ahead === 0; });
        var b = h('button', { class: 'btn sm danger', disabled: !clean, title: clean ? 'Moves it to ~/.cache/simabworkspace/removed-copies on the server (not deleted)'
          : 'Something in it is not committed or not pushed', onclick: function () {
          confirmDlg('Put aside ' + f.folder + '? Nobody worked in it for 30 days and everything in it is pushed. It moves to ~/.cache/simabworkspace/removed-copies on the server.', 'Put aside', true).then(function (ok) {
            if (!ok) return;
            b.disabled = true; acting++;
            api('POST', 'sync/' + encodeURIComponent(p.name) + '/remove-copy', { copy: f.copy }).then(function () {
              acting--; toast(f.folder + ' put aside', 'ok'); loadComputers();
            }).catch(function (e) { acting--; b.disabled = false; fail(e); });
          });
        } }, 'Remove this old copy…');
        return h('div', { class: 'sy-acts' }, h('span', { class: 'muted', style: 'font-size:12px' }, 'Not used for 30 days. '), b);
      }
      var cards = c.folders.map(function (f) {
        return h('div', { class: 'sy-comp' + (f.mine ? ' mine' : '') },
          h('div', { class: 'sy-comp-h' }, h('b', null, folderName(f)), h('span', { class: 'mono muted' }, f.folder),
            h('span', { class: 'grow' }),
            f.who.map(function (w) {
              var y = w.sync, st = !y ? '' : y.conflicts ? plural(y.conflicts, 'conflict') : y.paused ? 'paused' : y.label;
              return h('span', { class: 'sy-who' + (w.online ? ' on' : ''), title: w.here ? 'this device' : w.online ? 'connected now' : 'last seen ' + agoS(w.seen) },
                h('i', { class: 'dot ' + (w.online ? 'ok' : '') }), w.web ? 'Web' : w.name, w.here || w.online ? '' : ' · ' + agoS(w.seen),
                st ? h('span', { class: 'sy-wst ' + (y.conflicts || y.state === 'err' ? 'err' : y.paused ? 'warn' : '') }, ' · ' + st) : null);
            }),
            !f.who.length ? h('span', { class: 'muted', style: 'font-size:12px' }, f.copy ? 'its computer has not been seen' : 'no device works here') : null),
          f.repos.length ? h('div', { class: 'sy-repos' }, f.repos.map(function (r) {
            var m = mineF && !f.mine ? mineF.repos.filter(function (x) { return x.repo === r.repo; })[0] : null;
            return h('div', { class: 'sy-repo' },
              h('span', { class: 'mono sy-rn' }, r.repo === '.' ? '(root)' : r.repo),
              h('span', { class: 'mono muted' }, r.branch),
              h('span', { class: 'sy-rc', dir: 'auto', title: r.head }, h('span', { class: 'mono' }, (r.head || '').slice(0, 7)), ' ', r.subject, h('span', { class: 'muted' }, r.when ? ' · ' + agoS(r.when) : '')),
              compBadges(r, m ? { head: m.head, isMine: false } : { isMine: true }));
          })) : h('div', { class: 'muted', style: 'font-size:12px' }, 'No git repository here'),
          mergeBtn(f), moveBtns(f), staleBtn(f));
      });
      compSummary.replaceChildren(!others ? '' : h('div', { class: 'sy-alert ' + (issues.length ? 'warn' : 'ok') },
        h('div', null, issues.length ? plural(issues.length, 'thing') + ' not the same on your other computers' : '✓ Same commit on all ' + c.folders.length + ' copies'),
        h('div', { class: 'sy-acts' }, h('button', { class: 'btn sm', onclick: function () { show(CT, true); } }, 'Computers'))));
      var nb = tabBtns[CT].lastChild;
      nb.textContent = issues.length ? String(issues.length) : ''; nb.classList.toggle('hidden', !issues.length); nb.classList.add('warn');
      return [jobBox, head, crowdNote].concat(cards, [keptBox, liveBox]).filter(Boolean);
    }
    // removed copies and move backups still on the server: their size, and Delete (for good)
    var keptBox = h('div'), keptSeq = 0, keptAt = 0, deleting = 0;
    function loadKept(auto) {
      if (closed || (auto && deleting)) return;
      var seq = ++keptSeq;
      keptAt = Date.now();
      api('GET', 'sync/' + encodeURIComponent(p.name) + '/kept').then(function (r) {
        if (seq !== keptSeq || closed || (auto && deleting)) return;
        var items = r.items || [];
        if (!items.length) { keptBox.replaceChildren(); return; }
        var total = items.reduce(function (n, x) { return n + (x.size || 0); }, 0);
        keptBox.replaceChildren(h('div', { class: 'sy-comp sy-kept' },
          h('div', { class: 'sy-comp-h' }, h('b', null, 'Old copies and backups'), h('span', { class: 'muted' }, fmtBytes(total) + ' on the server')),
          h('div', { class: 'sy-repos' }, items.map(function (x) {
            var d = x.name.slice(-15), when = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) + ' ' + d.slice(9, 11) + ':' + d.slice(11, 13);
            var what = x.kind === 'copy' ? 'Removed copy' : 'Backup', size = x.size == null ? 'size unknown' : fmtBytes(x.size);
            var b = h('button', { class: 'btn sm danger', disabled: x.needed, title: x.needed ? 'The move is not finished yet: this backup is still needed' : 'Delete for good', onclick: function () {
              confirmDlg('Delete for good? ' + x.path + ' (' + size + '). This cannot be undone.', 'Delete', true).then(function (ok) {
                if (!ok) return;
                b.disabled = true; b.textContent = 'Deleting…'; deleting++;
                api('POST', 'sync/' + encodeURIComponent(p.name) + '/kept-delete', { kind: x.kind, name: x.name }).then(function () {
                  deleting--; toast(x.name + ' deleted', 'ok'); loadKept();
                }).catch(function (e) { deleting--; fail(e); loadKept(); });
              });
            } }, 'Delete…');
            return h('div', { class: 'sy-repo' }, h('span', null, what), h('span', { class: 'muted' }, size),
              h('span', { class: 'sy-rc mono', title: x.path }, when + ' · ' + x.path), b);
          }))));
      }).catch(function (e) { if (seq === keptSeq && !auto) keptBox.replaceChildren(h('div', { class: 'add-err' }, 'Old copies and backups: ' + e.message)); });
    }
    // Live while the window is open: the move's step and the sync every 2 s, the copies 3 s after the last answer
    var job = null, acting = 0, jobBox = h('div'), liveBox = h('div', { class: 'muted sy-live', style: 'font-size:12px;text-align:right' });
    var comp = null, compKey = '', compSeq = 0, compBusy = false, compAt = 0, compErr = '', foldersKey = '', liveBusy = false;
    function secs(n) { return n < 60 ? n + 's' : Math.floor(n / 60) + 'm ' + n % 60 + 's'; }
    function drawComputers(force) {
      if (!comp) return;
      // the minute is part of it: "5m ago" moves on by itself
      var key = JSON.stringify([comp, job && job.running, project(p.name) && project(p.name).copyOf, Math.floor(Date.now() / 60000)]);
      if (!force && (key === compKey || acting)) return;
      compKey = key;
      panes[CT].replaceChildren.apply(panes[CT], computersPane(comp));
    }
    function drawLive() {
      liveBox.textContent = compErr ? 'Not live: ' + compErr + (compAt ? ' · last read ' + secs(Math.round((Date.now() - compAt) / 1000)) + ' ago' : '') : '● Live';
      var j = job;
      jobBox.replaceChildren(!j || (!j.running && j.ok) ? '' : h('div', { class: 'sy-alert sy-job ' + (j.running ? '' : 'warn') },
        h('div', null, j.running ? h('b', null, (j.n ? j.n + '/' + j.of + ' · ' : '') + j.step + '…') : h('b', null, 'The move stopped'),
          h('div', { class: 'muted', style: 'font-size:12px' }, j.running ? secs(j.secs) + ' · keep the app open' : j.why))));
    }
    function loadComputers(auto) {
      if (closed || (auto && (compBusy || acting))) return;
      var seq = ++compSeq;
      compBusy = true;
      if (!comp) panes[CT].replaceChildren(h('div', { class: 'muted' }, 'Reading every copy on the server…'));
      api('GET', 'sync/' + encodeURIComponent(p.name) + '/computers').then(function (c) {
        if (seq !== compSeq || closed) return;
        compBusy = false; compErr = ''; compAt = Date.now(); comp = c;
        drawComputers(!auto);
        drawLive();
        var fk = JSON.stringify(c.folders.map(function (f) { return [f.folder, f.merged]; }));
        if (fk !== foldersKey || Date.now() - keptAt > 60000) loadKept(true);       // its sizes are slow to read
        foldersKey = fk;
      }).catch(function (e) {
        if (seq !== compSeq || closed) return;
        compBusy = false; compErr = e.message;
        if (comp) { drawComputers(!auto); drawLive(); }                              // the last answer stays, marked as not live
        else panes[CT].replaceChildren(h('div', { class: 'add-err' }, e.message));
        compNext = Date.now() + 5000;
      });
    }
    var compNext = 0;
    function live() {
      if (closed || liveBusy) return;
      liveBusy = true;
      api('GET', 'sync/' + encodeURIComponent(p.name) + '/live').then(function (r) {
        liveBusy = false;
        if (closed) return;
        var was = job;
        job = r.job || null;
        drawLive();
        if ((was && was.running) !== (job && job.running) || (was && job && was.n !== job.n)) {   // a step ended: what it changed
          drawComputers(false); loadComputers(); loadDetails(true);
          if (was && was.running && !job.running) { loadKept(true); refreshProjects(); }
        }
      }).catch(function () { liveBusy = false; });
    }
    function tick() {
      if (document.hidden) return;
      live();
      loadDetails(true);
      if (cur === CT && Date.now() > compNext && Date.now() - compAt >= 3000) loadComputers(true);
      else if (cur === CT) { drawComputers(false); drawLive(); }
    }
    load();
    loadComputers();
    live();
    liveTimer = setInterval(tick, 2000);
  }

  // ------------------------------------------------------------------ docker on the server
  function ago(iso) {
    var t = Date.parse(iso || '');
    if (!t || t < 86400000) return '';
    var s = Math.max(0, (Date.now() - t) / 1000);
    return s < 60 ? Math.round(s) + 's' : s < 3600 ? Math.round(s / 60) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd';
  }
  var CLEAN_EXIT = [0, 137, 143];
  function containerState(c) {
    var restarts = c.restarts ? ' · ' + plural(c.restarts, 'restart') : '';
    if (c.state === 'running') {
      if (c.health === 'unhealthy') return ['err', 'unhealthy'];
      if (c.health === 'starting') return ['busy', 'starting'];
      return ['ok', 'up ' + ago(c.startedAt) + restarts];
    }
    if (c.state === 'restarting') return ['err', 'restarting' + restarts];
    if (c.state === 'paused') return ['warn', 'paused'];
    if (c.state === 'exited' || c.state === 'dead') {
      var crashed = CLEAN_EXIT.indexOf(c.exitCode) < 0;
      var when = ago(c.finishedAt);
      return [crashed ? 'err' : '', (crashed ? 'crashed · exit ' + c.exitCode : 'stopped') + (when ? ' · ' + when + ' ago' : '')];
    }
    return ['', c.state || 'unknown'];
  }

  function dockerTab(p, c, action) { openSession({ kind: 'docker', project: p.name, container: c.name, action: action }); }

  function dockerDialog(p) {
    var body = h('div', { class: 'dk' }, h('div', { class: 'muted' }, 'Reading the containers on the server…'));
    var timer = null, busy = false;
    var md = openModal({
      title: 'Docker — ' + p.name, size: 'wide', body: body,
      foot: [h('span', { class: 'muted left', style: 'font-size:12px' }, 'Containers started from this project’s folder on the server'),
        h('button', { class: 'btn', onclick: function () { load(); } }, 'Refresh'),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')],
      onclose: function () { clearInterval(timer); }
    });
    function act(c, action, btn) {
      btn.disabled = true;
      busy = true;
      api('POST', 'docker/' + encodeURIComponent(p.name), { container: c.name, action: action }).then(function (d) {
        busy = false;
        toast((c.service || c.name) + ': ' + { start: 'started', stop: 'stopped', restart: 'restarted' }[action], 'ok');
        render(d);
        refreshDocker();
      }).catch(function (e) { busy = false; btn.disabled = false; fail(e); });
    }
    function portChip(c, pt) {
      var t = S.tunnels.find(function (x) { return x.project === p.name && x.remotePort === pt.host && /^(127\.0\.0\.1|localhost)$/.test(x.remoteHost); });
      var label = ':' + pt.host + (pt.host !== pt.port ? '→' + pt.port : '');
      if (t) {
        return h('button', { class: 'pchip on ' + t.state, title: 'Forwarded: localhost:' + t.localPort + ' on this machine' + (t.state === 'up' ? '' : ' (' + t.state + ')') + '\nclick for options',
          onclick: function (e) { tunnelMenu(t, e.currentTarget); } }, label, h('span', { class: 'pto' }, '⇄ ' + t.localPort));
      }
      if (S.web) return h('span', { class: 'pchip', title: 'Port ' + pt.host + ' on the server (' + pt.proto + ')' }, label);
      return h('button', { class: 'pchip', title: 'Port ' + pt.host + ' on the server (' + pt.proto + ')\nclick: reach it from this machine (localhost:' + pt.host + ')',
        onclick: function () { addTunnel(p, { name: c.service || c.name, remoteHost: '127.0.0.1', remotePort: pt.host, localPort: pt.host, on: true, http: false }); setTimeout(load, 300); } }, label);
    }
    function row(c) {
      var st = containerState(c);
      var running = c.state === 'running' || c.state === 'restarting';
      var b = function (label, title, fn, cls) {
        var btn = h('button', { class: 'btn sm' + (cls ? ' ' + cls : ''), title: title, onclick: function () { fn(btn); } }, label);
        return btn;
      };
      return h('div', { class: 'dkrow' },
        h('i', { class: 'dot ' + st[0] }),
        h('div', { class: 'dkname' }, h('b', null, c.service || c.name), h('span', { class: 'muted mono', title: c.name }, c.image)),
        h('span', { class: 'dkst ' + st[0] }, st[1]),
        h('span', { class: 'dkports' }, c.ports.filter(function (pt) { return pt.proto === 'tcp'; }).map(function (pt) { return portChip(c, pt); })),
        h('span', { class: 'dkacts' },
          b('Logs', 'Follow the logs in a tab', function () { dockerTab(p, c, 'logs'); }),
          running ? b('Shell', 'A shell inside the container, in a tab', function () { dockerTab(p, c, 'shell'); }) : null,
          b(running ? 'Restart' : 'Start', running ? 'Restart the container' : 'Start the container', function (btn) { act(c, running ? 'restart' : 'start', btn); }),
          running ? b('Stop', 'Stop the container', function (btn) { act(c, 'stop', btn); }) : null,
          c.compose && c.service ? b('Rebuild', 'docker compose up -d --build ' + c.service + ' — in a tab', function () { dockerTab(p, c, 'rebuild'); md.close(); }) : null));
    }
    function render(d) {
      var rows = [];
      if (d.error) rows.push(h('div', { class: 'add-err' }, d.error));
      var groups = {};
      d.containers.forEach(function (c) { (groups[c.compose || '—'] = groups[c.compose || '—'] || []).push(c); });
      Object.keys(groups).sort().forEach(function (g) {
        var list = groups[g].sort(function (a, b) { return (a.service || a.name).localeCompare(b.service || b.name); });
        var up = list.filter(function (c) { return c.state === 'running'; }).length;
        rows.push(h('div', { class: 'sec' }, (g === '—' ? 'other containers' : g) + ' · ' + up + '/' + list.length + ' running'));
        list.forEach(function (c) { rows.push(row(c)); });
      });
      if (!d.containers.length && !d.error) rows.push(h('div', { class: 'muted' }, 'No containers from this project on the server. Start them with docker compose (a ▶ run command on the server is handy), and they show up here.'));
      body.replaceChildren.apply(body, rows);
    }
    function load() {
      if (busy) return;
      api('GET', 'docker/' + encodeURIComponent(p.name)).then(render).catch(function (e) {
        if (!body.querySelector('.dkrow')) body.replaceChildren(h('div', { class: 'add-err' }, e.message));
      });
    }
    load();
    timer = setInterval(function () { if (!document.hidden) load(); }, 6000);
  }

  function dockerLine(p) {
    var d = S.docker[p.name];
    if (!d || !d.total) return null;
    var cls = d.bad ? 'err' : d.running < d.total ? 'warn' : 'ok';
    return h('div', { class: 'cmd dkline', title: 'Docker on the server: ' + d.running + ' of ' + d.total + ' running' + (d.bad ? ', ' + d.bad + ' with problems' : '') + '\nclick for logs, restart, ports',
      onclick: function () { dockerDialog(p); } },
      h('span', { class: 'ic' }, '▣'), h('span', { class: 'nm' }, 'docker'),
      h('span', { class: 'gb dk ' + cls }, d.running + '/' + d.total));
  }

  function refreshDocker() {
    return api('GET', 'docker-summary?since=' + (S.dockerSeq || 0)).then(function (d) {
      if (S.dockerSeq !== undefined) {
        d.events.forEach(function (e) {
          var p = project(e.project);
          toast(e.project + ' · ' + (e.service || e.name) + ': ' + e.why, 'err', { timeout: 20000, onclick: p ? function () { dockerDialog(p); } : null });
          notify('Container ' + e.why, e.project + ' · ' + (e.service || e.name));
        });
      }
      S.dockerSeq = d.seq;
      var key = JSON.stringify(d.summary);
      S.docker = d.summary;
      if (key !== S.dockerKey) { S.dockerKey = key; renderProjects(); }
    }).catch(function () {});
  }

  // ------------------------------------------------------------------ port forwarding (ssh tunnels)
  function tunnelUrl(t) { return 'http://localhost:' + t.localPort + '/'; }
  function tunnelTitle(t) {
    var s = 'localhost:' + t.localPort + ' on this machine → ' + t.remoteHost + ':' + t.remotePort + ' on the server';
    if (t.state === 'up') s += '\nconnected';
    else if (t.state === 'connecting') s += '\nconnecting…';
    else if (t.state === 'error') s += '\n' + t.error;
    else s += '\noff — click to connect';
    return s;
  }
  function projectTunnels(name) { return S.tunnels.filter(function (t) { return t.project === name; }); }
  function plainTunnel(t) { return { id: t.id, name: t.name, localPort: t.localPort, remoteHost: t.remoteHost, remotePort: t.remotePort, on: t.on, http: t.http }; }

  function saveTunnels(name, list) {
    return api('POST', 'tunnels/' + encodeURIComponent(name), { tunnels: list }).then(function (d) {
      S.tunnels = d.tunnels;
      renderProjects();
      setTimeout(refreshTunnels, 3000);
      return d.tunnels;
    });
  }

  function addTunnel(p, spec) {
    if (spec.localPort < 1024) spec.localPort += 10000;     // low ports need admin rights on this machine
    var used = S.tunnels.map(function (t) { return t.localPort; });
    while (used.indexOf(spec.localPort) >= 0 && spec.localPort < 65535) spec.localPort++;
    var list = projectTunnels(p.name).map(plainTunnel).concat([spec]);
    return saveTunnels(p.name, list).then(function () {
      toast('localhost:' + spec.localPort + ' → server port ' + spec.remotePort, 'ok');
    }).catch(fail);
  }

  function toggleTunnel(t, on) {
    api('POST', 'tunnels/' + encodeURIComponent(t.project) + '/' + encodeURIComponent(t.id), { on: on === undefined ? !t.on : on }).then(function (d) {
      S.tunnels = d.tunnels;
      renderProjects();
      setTimeout(refreshTunnels, 3000);
    }).catch(fail);
  }

  function copyText(text) {
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast('Copied ' + text, 'ok'); }, function () {});
  }

  function tunnelMenu(t, anchor) {
    var p = project(t.project);
    menuAt(anchor, [
      { header: t.name + ' · localhost:' + t.localPort },
      t.on ? { label: 'Disconnect', action: function () { toggleTunnel(t, false); } } : { label: 'Connect', action: function () { toggleTunnel(t, true); } },
      { label: 'Open in the browser', action: function () { window.open(tunnelUrl(t), '_blank'); } },
      { label: 'Copy localhost:' + t.localPort, action: function () { copyText('localhost:' + t.localPort); } },
      p ? { label: 'Edit…', action: function () { tunnelsDialog(p); } } : null
    ]);
  }

  function tunnelLine(t) {
    var p = project(t.project);
    var dot = t.state === 'up' ? 'ok' : t.state === 'connecting' ? 'busy' : t.state === 'error' ? 'err' : '';
    var more = h('span', { class: 'tag', title: 'Options' }, '⋯');
    var el = h('div', { class: 'cmd tline' + (t.on ? ' running' : ''), title: tunnelTitle(t) + '\nclick: ' + (t.on ? 'disconnect' : 'connect') + ' · right-click: options',
      onclick: function (e) { if (e.target === more) { tunnelMenu(t, more); return; } toggleTunnel(t); },
      oncontextmenu: function (e) { e.preventDefault(); tunnelMenu(t, el); } },
      h('i', { class: 'dot ' + dot }), h('span', { class: 'nm' }, t.name),
      t.http && t.state === 'up' ? h('a', { class: 'tag tlink', href: tunnelUrl(t), target: '_blank', title: 'Open ' + tunnelUrl(t), onclick: function (e) { e.stopPropagation(); } }, ':' + t.localPort + ' ↗')
        : h('span', { class: 'tag' }, ':' + t.localPort), more);
    return p ? el : null;
  }

  function tunnelsDialog(p, pre) {
    var list = h('div');
    function row(t) {
      var name = h('input', { class: 'inp', value: t.name || '', placeholder: 'Name, e.g. postgres' });
      var lp = h('input', { class: 'inp mono', value: t.localPort ? String(t.localPort) : '', placeholder: 'same (≥1024)', inputmode: 'numeric' });
      var host = h('input', { class: 'inp mono', value: t.remoteHost || '127.0.0.1', placeholder: '127.0.0.1' });
      var rp = h('input', { class: 'inp mono', value: t.remotePort ? String(t.remotePort) : '', placeholder: '5432', inputmode: 'numeric' });
      var http = h('input', { type: 'checkbox' });
      http.checked = !!t.http;
      var st = t.state ? h('span', { class: 'dkst ' + (t.state === 'up' ? 'ok' : t.state === 'error' ? 'err' : ''), title: t.error || '' }, t.state === 'error' ? 'error' : t.state) : null;
      var box = h('div', { class: 'cmd-edit' },
        h('div', { class: 'top' }, name, st, h('button', { class: 'icon-btn', title: 'Remove', onclick: function () { box.remove(); } }, '✕')),
        h('div', { class: 'row trow' },
          h('label', null, h('span', null, 'this machine'), h('span', { class: 'mono muted' }, 'localhost:'), lp),
          h('span', { class: 'muted' }, '→'),
          h('label', null, h('span', null, 'on the server'), host, h('span', { class: 'mono muted' }, ':'), rp)),
        h('label', { class: 'check', style: 'margin-top:6px' }, http, ' a web page — show an ↗ link to open it'),
        t.error ? h('div', { class: 'add-err', style: 'margin-top:6px' }, t.error) : null);
      box._get = function () {
        return { id: t.id, name: name.value, localPort: lp.value.trim() || '', remoteHost: host.value.trim(), remotePort: rp.value.trim(),
          on: t.id ? !!t.on : true, http: http.checked };
      };
      return box;
    }
    var mine = projectTunnels(p.name);
    mine.forEach(function (t) { list.append(row(t)); });
    if (pre && !mine.some(function (t) { return String(t.remotePort) === String(pre.remotePort); })) list.append(row(pre));
    // what can be forwarded: the ports the project's containers publish on the server
    var avail = h('div', { class: 'tavail' }, h('span', { class: 'muted' }, 'Looking for open ports on the server…'));
    function rowsNow() { return Array.prototype.map.call(list.children, function (b) { return b._get(); }); }
    function renderAvail(cs) {
      var items = [];
      cs.forEach(function (c) {
        c.ports.filter(function (pt) { return pt.proto === 'tcp'; }).forEach(function (pt) {
          items.push({ name: c.service || c.name, port: pt.host, inner: pt.port, up: c.state === 'running', image: c.image });
        });
      });
      if (!items.length) { avail.replaceChildren(h('span', { class: 'muted' }, 'No published container ports found — add one by hand below.')); return; }
      avail.replaceChildren.apply(avail, items.map(function (it) {
        var done = rowsNow().some(function (t) { return String(t.remotePort) === String(it.port) && /^(127\.0\.0\.1|localhost)$/.test(t.remoteHost); });
        var b = h('button', { class: 'pchip' + (done ? ' on' : ''), disabled: done, title: done ? 'Already in the list' : it.name + ' (' + it.image + ')' + (it.up ? '' : ' — not running') + '\nclick to add',
          onclick: function () {
            list.append(row({ name: it.name, remoteHost: '127.0.0.1', remotePort: it.port, localPort: it.port < 1024 ? it.port + 10000 : it.port, http: false }));
            b.classList.add('on'); b.disabled = true;
          } }, h('b', null, it.name), ' :' + it.port + (it.inner !== it.port ? '→' + it.inner : ''), done ? ' ✓' : ' +');
        return b;
      }));
    }
    if (hasRemote(p)) api('GET', 'docker/' + encodeURIComponent(p.name)).then(function (d) { renderAvail(d.containers || []); })
      .catch(function (e) { avail.replaceChildren(h('span', { class: 'muted' }, 'Could not read the server’s ports: ' + e.message)); });
    else avail.replaceChildren(h('span', { class: 'muted' }, 'This project has no server folder.'));
    if (!mine.length) list.append(row({}));
    var md = openModal({
      title: 'Port forwarding — ' + p.name,
      body: [h('div', { class: 'muted', style: 'margin-bottom:10px;font-size:12px' },
        'Reach a port of the server from this machine, through SSH: a database for DBeaver, an API for Postman, a page in the browser. ',
        'Nothing is opened to the internet. A tunnel that is on reconnects by itself while the app runs.'),
        h('div', { class: 'sec' }, 'Open on the server — click to add'), avail,
        h('div', { class: 'sec' }, 'Forwarded'), list],
      foot: [h('button', { class: 'btn left', onclick: function () { list.append(row({})); } }, '+ Add'),
        h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: function () {
          var items = Array.prototype.map.call(list.children, function (b) { return b._get(); }).filter(function (t) { return String(t.remotePort).trim(); });
          saveTunnels(p.name, items).then(function () { md.close(); }).catch(fail);
        } }, 'Save')]
    });
  }

  function refreshTunnels() {
    return api('GET', 'tunnels').then(function (d) {
      var key = JSON.stringify(d.tunnels.map(function (t) { return [t.project, t.id, t.name, t.state, t.on, t.localPort, t.error, t.http]; }));
      S.tunnels = d.tunnels;
      if (key !== S.tunnelsKey) { S.tunnelsKey = key; renderProjects(); }
    }).catch(function () {});
  }

  // ------------------------------------------------------------------ Claude usage (limits, cost)
  var USAGE_NAMES = { five_hour: '5-hour limit', seven_day: 'weekly limit', seven_day_overage_included: 'weekly limit (model)' };
  function pct(w) { return Math.round((w.used || 0) * 100); }
  function resetIn(ts) {
    var s = ts - Date.now() / 1000;
    if (!ts || s <= 0) return '';
    var m = Math.max(1, Math.round(s / 60)), d = Math.floor(m / 1440), hh = Math.floor((m % 1440) / 60), mm = m % 60;
    return d ? d + 'd ' + hh + 'h' : hh ? hh + 'h ' + mm + 'm' : mm + 'm';
  }
  function money(v) { return '$' + (v >= 100 ? v.toFixed(0) : v.toFixed(2)); }
  function liveWindows(u) {
    var w = (u && u.limits && u.limits.windows) || {}, now = Date.now() / 1000, out = {};
    Object.keys(w).forEach(function (k) { if (!w[k].resetsAt || w[k].resetsAt > now) out[k] = w[k]; });
    return out;
  }
  function meter(label, w) {
    var p = pct(w);
    return h('span', { class: 'um' + (p >= 90 ? ' err' : p >= 70 ? ' warn' : '') },
      h('span', { class: 'ul' }, label), h('span', { class: 'ub' }, h('i', { style: 'width:' + Math.min(100, p) + '%' })), h('span', { class: 'up' }, p + '%'));
  }

  function renderUsage() {
    var el = $('#usage');
    if (!el) return;
    var u = S.usage, w = liveWindows(u);
    if (!w.five_hour && !w.seven_day && !(u && u.today)) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    var tip = [];
    if (w.five_hour) tip.push('5-hour limit: ' + pct(w.five_hour) + '% used' + (resetIn(w.five_hour.resetsAt) ? ', resets in ' + resetIn(w.five_hour.resetsAt) : ''));
    if (w.seven_day) tip.push('weekly limit: ' + pct(w.seven_day) + '% used' + (resetIn(w.seven_day.resetsAt) ? ', resets in ' + resetIn(w.seven_day.resetsAt) : ''));
    if (u.today) tip.push('today ≈ ' + money(u.today) + ' (API price)');
    el.title = 'Claude · ' + tip.join('\n') + '\nclick for details';
    el.replaceChildren.apply(el, [actionIcon('claude'), w.five_hour ? meter('5h', w.five_hour) : null, w.seven_day ? meter('7d', w.seven_day) : null,
      !w.five_hour && !w.seven_day ? h('span', { class: 'um' }, h('span', { class: 'ul' }, 'Claude today'), h('span', { class: 'up' }, money(u.today))) : null].filter(Boolean));
    // warn once per window when it gets close
    var f = w.five_hour;
    if (f) {
      var level = pct(f) >= 95 ? 95 : pct(f) >= 80 ? 80 : 0;
      var k = f.resetsAt + ':' + level;
      if (level && S.usageWarned !== k && S.usageWarned !== f.resetsAt + ':95') {
        S.usageWarned = k;
        toast('Claude: ' + pct(f) + '% of the 5-hour limit used' + (resetIn(f.resetsAt) ? ' — resets in ' + resetIn(f.resetsAt) : ''), 'warn', { timeout: 12000, onclick: claudeUsageDialog });
      }
    }
  }

  // ------------------------------------------------------------------ server load (CPU, memory, disk)
  function gb(b) { return b >= 1e12 ? (b / 1e12).toFixed(1) + ' TB' : b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.round(b / 1e6) + ' MB'; }
  function statMeter(label, p, title) {
    p = Math.max(0, Math.min(100, Math.round(p)));
    return h('span', { class: 'um' + (p >= 90 ? ' err' : p >= 75 ? ' warn' : ''), title: title },
      h('span', { class: 'ul' }, label), h('span', { class: 'ub' }, h('i', { style: 'width:' + p + '%' })), h('span', { class: 'up' }, p + '%'));
  }
  var memoryWarned = false;
  function renderStats() {
    var el = $('#server-stats'), d = S.stats;
    if (!el) return;
    if (!d || d.error || !d.memTotal) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    var mem = 100 * d.memUsed / d.memTotal, disk = d.diskTotal ? 100 * d.diskUsed / d.diskTotal : 0;
    if (mem < 85) memoryWarned = false;
    if (mem >= 90 && !memoryWarned && !document.hidden) {
      memoryWarned = true;
      toast('Server memory ' + Math.round(mem) + '% · Open server stats for details', 'err');
    }
    el.title = 'Server now — CPU ' + d.cpu + '% of ' + d.cores + ' cores (load ' + d.load.join(' ') + ')\n' +
      'Memory ' + gb(d.memUsed) + ' of ' + gb(d.memTotal) + '\nDisk ' + gb(d.diskUsed) + ' of ' + gb(d.diskTotal) + ' (' + gb(d.diskFree) + ' free)\nclick for details';
    el.replaceChildren(statMeter('cpu', d.cpu), statMeter('ram', mem), statMeter('disk', disk));
  }
  // Health: everything at a glance, each row opens its details
  function healthDialog() {
    var box = h('div', { class: 'health' });
    var md = openModal({ title: 'Health', body: box, onclose: function () { clearInterval(t); },
      foot: [h('span', { class: 'left muted' }, 'Updates every 5 seconds'), h('button', { class: 'btn primary', onclick: function () { md.close(); } }, 'Done')] });
    function row(level, title, detail, open) {
      return h('div', { class: 'hl-row ' + level + (open ? ' link' : ''), onclick: open ? function () { md.close(); open(); } : null },
        h('i', { class: 'hl-dot' }), h('div', { class: 'hl-main' }, h('b', null, title), h('small', null, detail)), open ? h('span', { class: 'muted' }, '›') : null);
    }
    function lv(v, warn, err) { return v >= err ? 'err' : v >= warn ? 'warn' : 'ok'; }
    function render() {
      var rows = [], d = S.stats;
      if (d && d.memTotal) {
        var mem = Math.round(100 * d.memUsed / d.memTotal), disk = Math.round(100 * d.diskUsed / d.diskTotal), cpu = Math.round(d.cpu || 0);
        var worst = [lv(cpu, 60, 85), lv(mem, 75, 90), lv(disk, 80, 92)].sort(function (a, b) { return ['ok', 'warn', 'err'].indexOf(b) - ['ok', 'warn', 'err'].indexOf(a); })[0];
        rows.push(row(worst, 'Server', 'CPU ' + cpu + '% · memory ' + mem + '% · disk ' + disk + '% · load ' + (d.load || []).map(function (x) { return (+x).toFixed(1); }).join(' '), statsDialog));
      } else rows.push(row('off', 'Server', 'no numbers yet', null));
      var C = window.SWComputers, info = C && C._info ? C._info() : null;
      if (info && info.devices) {
        var on = info.devices.filter(function (x) { return x.online; });
        var stuck = S.projects.filter(function (p) { var st = C.buildState(p.name); return st && st.on !== 'server' && !st.ok; });
        rows.push(row(stuck.length ? 'err' : info.devices.length && !on.length ? 'warn' : 'ok', 'Computers',
          (info.devices.length ? on.length + ' of ' + info.devices.length + ' connected' : 'none') + (stuck.length ? ' · cannot work now: ' + stuck.map(function (p) { return p.name; }).join(', ') : ''),
          function () { C.open(); }));
      }
      var net = document.getElementById('pc-net');
      if (net && !net.classList.contains('hidden')) {
        var q = (/q(\d)/.exec(net.className) || [])[1] | 0;
        rows.push(row(q >= 4 ? 'ok' : q >= 2 ? 'warn' : 'err', 'This computer ↔ server', (net.title || '').split('\n').join(' · '), null));
      }
      var sync = S.projects.filter(function (p) { return p.sync; });
      var bad = sync.filter(function (p) { return p.sync.conflicts || p.sync.state !== 'ok'; });
      if (sync.length) rows.push(row(bad.some(function (p) { return p.sync.conflicts; }) ? 'err' : bad.length ? 'warn' : 'ok', 'Sync',
        bad.length ? bad.map(function (p) { return p.name + ': ' + (p.sync.conflicts ? p.sync.conflicts + ' conflict' + (p.sync.conflicts > 1 ? 's' : '') : p.sync.label); }).join(' · ')
          : sync.length + ' project' + (sync.length > 1 ? 's' : '') + ' in sync', bad.length ? function () { syncDetails(bad[0]); } : null));
      var dk = S.projects.filter(function (p) { return S.docker[p.name] && S.docker[p.name].bad; });
      rows.push(row(dk.length ? 'err' : 'ok', 'Containers', dk.length ? dk.map(function (p) { return p.name + ': ' + S.docker[p.name].bad + ' with problems'; }).join(' · ') : 'no problems',
        dk.length ? function () { dockerDialog(dk[0]); } : null));
      var u = S.usage || {}, w = liveWindows(u), top = Object.keys(w).map(function (k) { return pct(w[k]); }).sort(function (a, b) { return b - a; })[0] || 0;
      rows.push(row(lv(top, 70, 90), 'Claude', runningTotal() + ' running · limit ' + top + '% used · today ≈ ' + money(u.today || 0) + ' (API price)', claudeUsageDialog));
      box.replaceChildren.apply(box, rows);
    }
    var t = setInterval(function () { refreshStats().then(render); }, 5000);
    render();
    refreshStats().then(render);
    refreshUsage();
    return md;
  }

  function refreshStats() {
    if (!serverReady() || document.hidden) return Promise.resolve();
    return api('GET', 'server-stats').then(function (d) { S.stats = d; renderStats(); }).catch(function () {});
  }
  function statsDialog() {
    var body = h('div', null, h('div', { class: 'muted' }, 'Reading the server…'));
    var timer = null;
    function procTable(rows, by) {
      return h('table', { class: 'ptable' },
        h('tr', null, h('th', null, 'process'), h('th', null, 'user'), h('th', { class: 'n' }, 'cpu*'), h('th', { class: 'n' }, 'memory')),
        rows.map(function (r) {
          return h('tr', null, h('td', { class: 'mono' }, r.name), h('td', { class: 'muted' }, r.user),
            h('td', { class: 'n' + (by === 'cpu' ? ' b' : '') }, r.cpu.toFixed(1) + '%'), h('td', { class: 'n' + (by === 'mem' ? ' b' : '') }, gb(r.rss)));
        }));
    }
    function big(label, p, text) {
      p = Math.max(0, Math.min(100, Math.round(p)));
      return h('div', { class: 'ubig' + (p >= 90 ? ' err' : p >= 75 ? ' warn' : '') },
        h('div', { class: 'uhead' }, h('b', null, label), h('span', { class: 'muted' }, text)),
        h('div', { class: 'ub' }, h('i', { style: 'width:' + p + '%' })));
    }
    var reading = false;
    function load() {
      if (document.hidden || reading) return;
      reading = true;
      api('GET', 'server-stats?top=1').then(function (d) {
        if (d.error) { body.replaceChildren(h('div', { class: 'muted' }, d.error)); return; }
        S.stats = d; renderStats();
        body.replaceChildren(
          big('CPU', d.cpu, d.cpu + '% of ' + d.cores + ' cores · load ' + d.load.join(' ')),
          big('Memory', 100 * d.memUsed / d.memTotal, gb(d.memUsed) + ' of ' + gb(d.memTotal) + (d.swapUsed > 1e8 ? ' · swap ' + gb(d.swapUsed) : '')),
          big('Disk', d.diskTotal ? 100 * d.diskUsed / d.diskTotal : 0, gb(d.diskUsed) + ' of ' + gb(d.diskTotal) + ' · ' + gb(d.diskFree) + ' free · ' + d.diskPath),
          (d.users || []).length ? h('div', null, h('div', { class: 'sec' }, 'Memory by user'),
            d.users.map(function (row) {
              var share = 100 * row.bytes / d.memTotal;
              return big(row.user, share, gb(row.bytes) + ' · ' + Math.round(share) + '%' + (share >= 25 ? ' · High' : ''));
            })) : h('div', { class: 'muted' }, 'User memory unavailable'),
          h('div', { class: 'sec' }, 'Most CPU'), procTable(d.topCpu || [], 'cpu'),
          h('div', { class: 'sec' }, 'Most memory'), procTable(d.topMem || [], 'mem'),
          h('div', { class: 'muted', style: 'font-size:11px;margin-top:6px' }, '* cpu of a process: its average since it started (100% = one core).'));
      }).catch(function (e) { body.replaceChildren(h('div', { class: 'muted' }, e.message)); })
        .finally(function () { reading = false; });
    }
    openModal({ title: 'Server — ' + (S.server && S.server.host || ''), body: body, onclose: function () { clearInterval(timer); } });
    load();
    timer = setInterval(load, 4000);
  }

  function renderCodexUsage(id, status) {
    var el = $('#codex-' + id);
    if (!el) return;
    var name = id === 'local' ? 'Local' : 'Server';
    var tip = ['Codex · ' + name];
    var items = [actionIcon('codex'), name];
    ['primary', 'secondary'].forEach(function (key) {
      var w = status.limits && status.limits[key];
      if (!w || !Number.isFinite(w.usedPercent) || (w.resetsAt && w.resetsAt <= Date.now() / 1000)) return;
      var n = w.windowDurationMins;
      var label = !n ? '' : n % 1440 === 0 ? n / 1440 + 'd' : n % 60 === 0 ? n / 60 + 'h' : n + 'm';
      var reset = resetIn(w.resetsAt);
      tip.push(limitLabel(w) + ': ' + w.usedPercent + '% used' + (reset ? ', resets in ' + reset : ''));
      items.push(statMeter(label, w.usedPercent, tip[tip.length - 1]));
    });
    if (items.length === 2) {
      items.push(codexState(status));
      if (status.provider) tip.push([status.provider, status.model].filter(Boolean).join(' · '));
    }
    el.replaceChildren.apply(el, items);
    el.title = tip.join('\n') + '\nClick for details';
    el.onclick = function () { usageDialog('codex'); };
    el.classList.remove('hidden');
  }

  function refreshUsage() {
    (S.web ? ['server'] : ['local', 'server']).forEach(function (id) {
      checkAI(id, false).then(function (status) { renderCodexUsage(id, status); });
    });
    return api('GET', 'usage').then(function (u) { S.usage = u; renderUsage(); }).catch(function () {});
  }

  function claudeUsageDialog() { usageDialog('claude'); }

  function usageDialog(initial) {
    var content = h('div', { class: 'usage-content' });
    var choices = ['codex', 'claude'].map(function (id) {
      return h('button', { class: 'usage-choice usage-' + id, onclick: function () { select(id); } },
        actionIcon(id), id === 'codex' ? 'Codex' : 'Claude');
    });
    var md = openModal({ title: 'AI usage', size: 'usage-dialog',
      body: [h('div', { class: 'usage-switch', role: 'group', 'aria-label': 'Provider' }, choices), content],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')] });
    function select(id) {
      choices.forEach(function (b) { b.setAttribute('aria-pressed', String(b.classList.contains('usage-' + id))); });
      var details = h('div', { class: 'usage-details' });
      function showClaude() { renderClaudeUsage(details, md); }
      var accounts = servicePanel(id, id === 'claude' ? function () { refreshUsage().then(showClaude); } : null);
      content.replaceChildren(accounts, details);
      content.scrollTop = 0;
      accounts.refresh(false);
      if (id === 'claude') showClaude();
      else {
        details.append(h('button', { class: 'btn', onclick: function () {
          var button = this;
          button.disabled = true;
          api('GET', 'codex-usage').then(function (r) {
            md.close();
            adminUsageDialog(Object.assign({}, r, { installed: true, personal: true }), true);
          }).catch(fail).finally(function () { button.disabled = false; });
        } }, 'Server token usage…'));
        if (!S.web) details.append(h('button', { class: 'btn', onclick: function () {
          var button = this;
          button.disabled = true;
          api('GET', 'codex-local-usage').then(function (r) {
            md.close();
            adminUsageDialog(Object.assign({}, r, { installed: true, personal: true, local: true }), true);
          }).catch(fail).finally(function () { button.disabled = false; });
        } }, 'This computer token usage…'));
        api('GET', 'admin-usage').then(function (r) {
        if (!r || !r.admin) return;
        details.append(h('button', { class: 'btn', onclick: function () {
          md.close();
          adminUsageDialog(r.codex ? Object.assign({}, r.codex, { installed: true }) : { me: r.me }, true);
        } }, 'Use per user…'));
        }).catch(function () {});
      }
    }
    select(initial === 'claude' || (initial !== 'codex' && S.settings.chatProvider === 'claude') ? 'claude' : 'codex');
  }

  function renderClaudeUsage(details, md) {
    var u = S.usage || {}, w = liveWindows(u), rows = [];
    rows.push(h('div', { class: 'sec' }, 'Claude subscription limits'));
    var keys = Object.keys(w);
    if (!keys.length) rows.push(h('div', { class: 'muted' }, 'Not known yet — shown after Claude answers in a chat here.'));
    keys.forEach(function (k) {
      var x = w[k], p = pct(x);
      rows.push(h('div', { class: 'ubig' + (p >= 90 ? ' err' : p >= 70 ? ' warn' : '') },
        h('div', { class: 'uhead' }, h('b', null, USAGE_NAMES[k] || k), h('span', { class: 'muted' }, p + '% used' + (resetIn(x.resetsAt) ? ' · resets in ' + resetIn(x.resetsAt) : ''))),
        h('div', { class: 'ub' }, h('i', { style: 'width:' + Math.min(100, p) + '%' }))));
    });
    if (u.limits && u.limits.status === 'rejected') rows.push(h('div', { class: 'add-err' }, 'The limit is reached — Claude answers again when it resets.'));
    if (u.limits && u.limits.updated) rows.push(h('div', { class: 'muted', style: 'font-size:11.5px;margin-top:6px' }, 'As of Claude’s last answer, ' + (ago(new Date(u.limits.updated * 1000).toISOString()) || '0s') + ' ago.'));
    var limits = h('section', { class: 'usage-block' }, rows);
    rows = [];
    rows.push(h('div', { class: 'sec' }, 'Cost at API prices · today ' + money(u.today || 0) + ' · last 7 days ' + money(u.week || 0)));
    rows.push(h('div', { class: 'muted', style: 'font-size:11.5px;margin-bottom:8px' }, 'What the same use would cost on the Claude API. On a Claude subscription you do not pay it — it shows where the limit goes.'));
    (u.days || []).slice(0, 14).forEach(function (d) {
      var ps = Object.keys(d.projects).sort(function (a, b) { return d.projects[b] - d.projects[a]; });
      rows.push(h('div', { class: 'kv' }, h('span', { class: 'k mono' }, d.day), h('span', { class: 'v' }, h('b', null, money(d.total)), '  ',
        h('span', { class: 'muted' }, ps.map(function (n) { return n + ' ' + money(d.projects[n]); }).join(' · ')))));
    });
    if (!(u.days || []).length) rows.push(h('div', { class: 'muted' }, 'Nothing yet.'));
    var adm = h('div');                               // admins only: everyone's use on the server
    details.replaceChildren(limits, h('section', { class: 'usage-block' }, rows), adm);
    api('GET', 'admin-usage').then(function (r) {
      if (!r || !r.admin) return;
      adm.append(h('div', { class: 'sec' }, 'Everyone on the server'),
        h('button', { class: 'btn', onclick: function () { md.close(); adminUsageDialog(r); } }, 'Use per user…'));
    }).catch(function () {});
  }

  function codexVersionCard() {
    var box = h('div', { class: 'codex-version' }), busy = false, installed = '';
    function render(message, release) {
      var row = h('div', { class: 'svc' }, h('b', { class: 'mono' }, installed ? 'v' + installed : 'Codex CLI'),
        h('button', { class: 'btn sm', disabled: busy, onclick: function () { load('check'); } }, 'Check for updates'));
      if (release) row.append(h('button', { class: 'btn primary', onclick: function () {
        confirmDlg('Update Codex to v' + release + ' for all server users? Existing chats keep their current version.', 'Update Codex')
          .then(function (ok) { if (ok) load('update', release); });
      } }, 'Update to v' + release));
      box.replaceChildren(row, h('div', { class: 'muted', role: 'status' }, message));
    }
    function load(action, wanted) {
      if (busy) return;
      busy = true;
      render(action === 'update' ? 'Updating server Codex…' : action === 'check' ? 'Checking for updates…' : 'Reading installed version…');
      api('POST', 'codex-version', { action: action, version: wanted }).then(function (r) {
        if (r.failed || !r.version) throw new Error();
        installed = r.version;
        busy = false;
        if (action === 'update') {
          if (r.updated) delete aiChecks.server;
          render(r.updated ? 'Updated. Open a new chat to use this version.' : 'Update failed. Check for updates again.');
        } else if (action === 'check') {
          render(r.available ? 'Latest stable version: v' + r.latest + (r.managed ? '' : ' · Server updater not configured') :
            'Up to date · Latest stable version: v' + r.latest, r.available && r.managed ? r.latest : '');
        } else render(r.managed ? 'Shared by all server users.' : 'Server updater not configured.');
      }).catch(function () {
        busy = false;
        render(action === 'update' ? 'Could not confirm the update. Check again.' : 'Could not check the version. Try again.');
      });
    }
    box.refresh = function () { if (!box.childNodes.length) load('version'); };
    return box;
  }

  function codexAdminCard() {
    var box = h('div', { class: 'slogin codex-admin' }), busy = false, timer;
    function load(action) {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      if (action !== 'poll') box.replaceChildren(h('span', { class: 'muted' }, action ? 'Starting sign-in…' : 'Checking…'));
      api(action ? 'POST' : 'GET', 'codex-shared-login', action ? { action: action } : undefined)
        .then(function (r) {
          busy = false;
          if (box.isConnected === false) return;
          var pending = r.state === 'pending', ok = r.state === 'connected';
          var label = { connected: 'Signed in', login: 'Sign in required', missing: 'Codex is not installed',
            unconfigured: 'Shared login storage is unavailable', failed: 'Sign-in failed or expired',
            pending: r.code ? 'Waiting for approval' : 'Getting device code…' }[r.state] || 'Unable to verify login';
          var head = h('div', { class: 'slogin-head', role: 'status' },
            h('span', { class: 'sdot ' + (ok ? 'on' : pending ? '' : 'err') }), h('b', null, label));
          box.replaceChildren(head);
          if (pending) {
            if (r.code) box.append(h('div', { class: 'svc' },
              h('b', { class: 'mono', style: 'user-select:all' }, r.code),
              h('button', { class: 'btn sm', onclick: function () { copyText(r.code); } }, 'Copy code'),
              h('a', { class: 'btn primary', href: 'https://auth.openai.com/codex/device', target: '_blank', rel: 'noopener noreferrer' }, 'Open ChatGPT ↗')));
            timer = setTimeout(function () { if (document.body.contains(box)) load('poll'); }, 3000);
            return;
          }
          head.append(h('button', { class: 'btn sm', onclick: function () { load(); } }, 'Refresh'));
          if (r.state !== 'unconfigured' && r.state !== 'missing') {
            box.append(h('div', { class: 'muted' }, 'Signing in updates all linked server users. Personal logins stay separate.'),
              h('button', { class: 'btn primary', onclick: function () { load('start'); } }, ok ? 'Sign in again' : 'Sign in with ChatGPT'));
          }
          if (r.limits) box.append.apply(box, limitRows(r.limits));
        }).catch(function () {
          busy = false;
          box.replaceChildren(h('span', { class: 'add-err' }, 'Could not check server login. '),
            h('button', { class: 'btn sm', onclick: function () { load(); } }, 'Retry'));
        });
    }
    box.refresh = function () { if (!box.childNodes.length) load(); };
    return box;
  }

  // Settings → Claude: one admin's Claude login for users without their own; a live dot shows its state
  function sharedLoginCard() {
    var box = h('div', { class: 'slogin' }, h('div', { class: 'slogin-head' }, h('span', { class: 'sdot' }), h('b', null, 'Shared Claude login'), h('span', { class: 'muted' }, 'Checking…')));
    box.admin = api('GET', 'shared-login').then(function (r) { sharedLoginBox(box, r); return r.admin === true; }).catch(function (e) {
      box.textContent = '';
      box.append(h('div', { class: 'slogin-head' }, h('span', { class: 'sdot err' }), h('b', null, 'Shared Claude login'), h('span', { class: 'add-err' }, 'Could not load: ' + ((e && e.message) || 'no answer from the app'))));
    });
    return box;
  }

  function sharedLoginBox(box, r) {
    if (!r || r.web === false) { box.remove(); return; }
    box.textContent = '';
    var USING = { own: 'Your own Claude login', shared: 'The shared Claude login', none: 'No Claude login' };
    var using = r.using || '';
    box.append(h('div', { class: 'slogin-head' }, h('span', { class: 'sdot' + (using === 'none' ? ' err' : using ? ' on' : r.on ? ' on' : '') }),
        h('b', null, using ? 'Your chats use: ' + USING[using] : 'Shared Claude login'),
        h('span', { class: 'slogin-st' + (r.on ? ' on' : '') }, r.on ? 'Shared: on' : 'Shared: off')),
      h('div', { class: 'muted', style: 'font-size:11.5px;margin:4px 0 8px' },
        (r.own === 'expired' ? 'Your own login has expired (claude auth login renews it). ' : '') + (r.on
          ? 'Shared login set ' + (r.by ? 'by ' + r.by : 'on the server') + '. Users without their own Claude login use it.'
          : 'Every user signs in to Claude on their own.')));
    if (r.on && r.own) {                              // both: pick one (new chats; a running chat keeps its login)
      var seg = h('div', { class: 'seg slogin-use' });
      [['auto', 'Auto'], ['own', 'Mine'], ['shared', 'Shared']].forEach(function (o) {
        seg.append(h('button', { class: 'btn sm' + ((r.pref || 'auto') === o[0] ? ' active' : ''), title: o[0] === 'auto' ? 'Mine while it is valid, else the shared one' : '',
          onclick: function () {
            api('POST', 'shared-login', { use: o[0] }).then(function (d) { sharedLoginBox(box, d); toast('New chats use: ' + USING[d.using || 'none'], 'ok'); })
              .catch(function (e) { toast((e && e.message) || 'Could not switch', 'warn'); });
          } }, o[1]));
      });
      box.append(h('div', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:8px' }, h('span', { class: 'muted', style: 'font-size:11.5px' }, 'Use for new chats:'), seg));
    }
    if (r.command) {                                  // installed app: one sudo line on the server finishes it
      box.append(h('div', { class: 'muted', style: 'font-size:11.5px' }, 'Run once on the server to finish:'),
        h('div', { class: 'mono', style: 'user-select:all;word-break:break-all;margin:4px 0 8px' }, r.command),
        h('button', { class: 'btn', onclick: function () { copyText(r.command); } }, 'Copy'));
      return;
    }
    if (!r.admin) {
      box.append(h('div', { class: 'muted', style: 'font-size:11.5px' },
        'Only a server admin can set it. Make yourself one with Admin usage → Install (sudo python3 admin_usage.py install --admins <you>), then reopen this window.'));
      return;
    }
    var inp = h('input', { class: 'inp', type: 'password', placeholder: 'token from: claude setup-token', autocomplete: 'off' });
    function save(tok) {
      api('POST', 'shared-login', { token: tok }).then(function (d) { sharedLoginBox(box, d); if (!d.command) toast(d.on ? 'Shared login saved' : 'Shared login removed', 'ok'); })
        .catch(function (e) { toast((e && e.message) || 'Could not save', 'warn'); });
    }
    box.append(inp, h('div', { style: 'display:flex;gap:6px;margin-top:6px' },
      h('button', { class: 'btn', onclick: function () { if (inp.value.trim()) save(inp.value.trim()); } }, r.on ? 'Replace' : 'Save'),
      r.on ? h('button', { class: 'btn', onclick: function () { save(''); } }, 'Remove') : null));
  }

  var ADMIN_USAGE_URL = 'https://raw.githubusercontent.com/EsmailEmami/simabworkspace/main/gui/admin_usage.py';
  // admins: every user's Claude use — a range, a daily chart, users ranked; a user → their projects; a project → its days
  function adminDays(from, to) {               // 'YYYY-MM-DD' list, from..to
    var out = [], d = new Date(from + 'T12:00:00'), end = new Date(to + 'T12:00:00');
    for (var n = 0; d <= end && n < 400; n++) { out.push(isoDay(d)); d.setDate(d.getDate() + 1); }
    return out;
  }
  function isoDay(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function fmtTok(n) { return n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'k' : String(n); }

  // one user's (or one project's) numbers per day in the range: {day: [usd, tokens, output, replies]}
  function adminSum(user, days, only) {
    var per = {}, set = {};
    days.forEach(function (d) { set[d] = 1; per[d] = [0, 0, 0, 0]; });
    Object.keys(user.series || {}).forEach(function (p) {
      if (only && p !== only) return;
      var s = user.series[p];
      Object.keys(s).forEach(function (d) { if (set[d]) for (var k = 0; k < 4; k++) per[d][k] += s[d][k]; });
    });
    return per;
  }
  function adminTotal(per) {
    var t = [0, 0, 0, 0, 0];
    Object.keys(per).forEach(function (d) { for (var k = 0; k < 4; k++) t[k] += per[d][k]; if (per[d][3]) t[4]++; });
    return { usd: t[0], tokens: t[1], output: t[2], replies: t[3], active: t[4] };
  }

  // daily bars, one hue; hover a day for its numbers
  function adminBars(days, per, label) {
    var max = Math.max.apply(null, days.map(function (d) { return per[d][0]; }).concat([0.0001]));
    var every = Math.max(1, Math.ceil(days.length / 8));
    return h('div', { class: 'achart', 'aria-label': label },
      h('div', { class: 'aybar' }, h('span', null, money(max)), h('span', null, '$0')),
      h('div', { class: 'acols' }, days.map(function (d, i) {
        var v = per[d];
        return h('div', { class: 'acol', title: d + ' · ' + money(v[0]) + ' · ' + fmtTok(v[1]) + ' tokens · ' + v[3] + ' replies' },
          h('i', { style: 'height:' + (v[0] > 0 ? Math.max(2, v[0] / max * 100) : 0) + '%' }),
          h('span', { class: 'axl' }, i % every === 0 ? d.slice(5) : ''));
      })));
  }

  function adminUsageDialog(r, codex) {
    var provider = codex ? 'Codex' : 'Claude';
    if (!r.installed) {
      var rows = [h('div', { class: 'muted' }, 'Not set up on the server yet (or set up by an older version). Run once on the server:'),
        h('div', { class: 'mono', style: 'user-select:all;word-break:break-all' }, 'curl -fsSLo /tmp/admin_usage.py ' + ADMIN_USAGE_URL +
          ' && sudo python3 /tmp/admin_usage.py install --admins ' + (r.me || 'you'))];
      var m0 = openModal({ title: provider + ' use per user', body: rows, foot: [h('button', { class: 'btn', onclick: function () { m0.close(); } }, 'Close')] });
      return;
    }
    var today = isoDay(new Date()), st = { range: 7, from: '', to: today, user: r.personal && r.users[0] || null, project: null };
    var body = h('div', { class: 'adash' });
    function rangeDays() {
      if (st.range) { var f = new Date(); f.setDate(f.getDate() - st.range + 1); return adminDays(isoDay(f), today); }
      return st.from && st.to && st.from <= st.to ? adminDays(st.from, st.to) : [today];
    }
    function where(u) {
      var ips = {};
      (u.online || []).forEach(function (o) { var f = (o.from || '').trim(); if (f && !/^tmux\(/.test(f) && !/^:/.test(f)) ips[f] = 1; });
      var n = (u.online || []).length, l = Object.keys(ips);
      return n ? 'online · ' + plural(n, 'session') + (l.length ? ' from ' + l.join(', ') : '') : (u.running || []).length ? 'Claude running' : 'offline';
    }
    function filters() {
      var chips = [[1, 'Today'], [7, '7 days'], [30, '30 days'], [60, '60 days']].map(function (x) {
        return h('button', { class: 'chip' + (st.range === x[0] ? ' on' : ''), onclick: function () { st.range = x[0]; draw(); } }, x[1]);
      });
      var from = h('input', { type: 'date', class: 'inp', value: st.from || rangeDays()[0], max: today });
      var to = h('input', { type: 'date', class: 'inp', value: st.to || today, max: today });
      function custom() { st.range = 0; st.from = from.value; st.to = to.value; draw(); }
      from.addEventListener('change', custom); to.addEventListener('change', custom);
      return h('div', { class: 'afilt' }, chips, h('span', { class: 'muted' }, 'from'), from, h('span', { class: 'muted' }, 'to'), to);
    }
    function crumbs() {
      return h('div', { class: 'acrumb' },
        h('a', { href: '#', onclick: function (e) { e.preventDefault(); st.user = st.project = null; draw(); } }, 'All users'),
        st.user ? [' › ', h('a', { href: '#', onclick: function (e) { e.preventDefault(); st.project = null; draw(); } }, st.user.user)] : null,
        st.project ? [' › ', h('span', { class: 'mono' }, st.project)] : null);
    }
    function stats(t, extra) {
      return h('div', { class: 'astats' },
        [['cost', money(t.usd)], ['tokens', fmtTok(t.tokens)], ['output', fmtTok(t.output)], [codex ? 'requests' : 'replies', String(t.replies)], ['active days', String(t.active)]].concat(extra || [])
          .map(function (x) { return h('div', { class: 'astat' }, h('b', null, x[1]), h('span', { class: 'muted' }, x[0])); }));
    }
    // ranked rows with a bar for the share: users or projects
    function ranked(items, onpick) {
      var max = Math.max.apply(null, items.map(function (x) { return x.t.usd; }).concat([0.0001]));
      return h('div', { class: 'arank' }, items.map(function (x) {
        return h('button', { class: 'arow' + (x.high ? ' high' : ''), onclick: function () { onpick(x); } },
          h('span', { class: 'an' }, h('b', null, x.name), x.high ? h('span', { class: 'tag' }, 'heavy use') : null),
          h('span', { class: 'ab' }, h('i', { style: 'width:' + (x.t.usd / max * 100) + '%' })),
          h('span', { class: 'av' }, money(x.t.usd)),
          h('span', { class: 'am muted' }, x.note || ''));
      }));
    }
    function sessions(u, days, project) {
      var ids = new Set();
      Object.keys(u.series || {}).forEach(function (name) {
        if (project && project !== name) return;
        days.forEach(function (day) {
          var row = u.series[name][day];
          if (row && row[4]) row[4].forEach(function (id) { ids.add(id); });
        });
      });
      return plural(ids.size, 'session');
    }
    function draw() {
      var days = rangeDays(), users = r.users || [], kids = [filters(), crumbs()];
      if (!st.user) {
        var all = {};
        days.forEach(function (d) { all[d] = [0, 0, 0, 0]; });
        var items = users.map(function (u) {
          var per = adminSum(u, days);
          days.forEach(function (d) { for (var k = 0; k < 4; k++) all[d][k] += per[d][k]; });
          return { name: u.user, u: u, high: u.high, t: adminTotal(per), note: codex ? fmtTok(adminTotal(per).tokens) + ' tokens · ' + sessions(u, days) : where(u) };
        }).sort(function (a, b) { return b.t.usd - a.t.usd; });
        var tot = adminTotal(all), active = items.filter(function (x) { return x.t.tokens > 0; }).length;
        kids.push(stats(tot, [['users', String(active)]]), h('div', { class: 'sec' }, 'Cost per day — all users'), adminBars(days, all, 'cost per day'),
          h('div', { class: 'sec' }, 'Users — click one for their projects'), ranked(items, function (x) { st.user = x.u; draw(); }));
      } else if (!st.project) {
        var u = st.user, per = adminSum(u, days);
        var projs = Object.keys(u.series || {}).map(function (p) {
          var t = adminTotal(adminSum(u, days, p));
          return { name: p, t: t, note: codex ? sessions(u, days, p) : t.replies ? plural(t.replies, 'reply') : '' };
        }).filter(function (x) { return x.t.tokens > 0; }).sort(function (a, b) { return b.t.usd - a.t.usd; });
        kids.push(h('div', { class: 'muted' }, codex ? sessions(u, days) : where(u) + ((u.running || []).length ? ' · working now: ' + u.running.map(function (x) { return x.path; }).join(', ') : '')),
          stats(adminTotal(per)), h('div', { class: 'sec' }, 'Cost per day — ' + u.user), adminBars(days, per, 'cost per day'),
          h('div', { class: 'sec' }, 'Projects — click one for its report'),
          projs.length ? ranked(projs, function (x) { st.project = x.name; draw(); }) : h('div', { class: 'muted' }, 'No use in this range.'));
      } else {
        var pp = adminSum(st.user, days, st.project), last = '';
        Object.keys((st.user.series || {})[st.project] || {}).forEach(function (d) { if (d > last) last = d; });
        kids.push(stats(adminTotal(pp), [['last used', last || '—']]), h('div', { class: 'sec' }, 'Cost per day — ' + st.project), adminBars(days, pp, 'cost per day'),
          h('table', { class: 'atable' }, h('tr', null, ['day', 'cost', 'tokens', 'output', codex ? 'requests' : 'replies'].map(function (x) { return h('th', null, x); })),
            days.slice().reverse().filter(function (d) { return pp[d][3]; }).map(function (d) {
              var v = pp[d];
              return h('tr', null, h('td', { class: 'mono' }, d), h('td', null, money(v[0])), h('td', null, fmtTok(v[1])), h('td', null, fmtTok(v[2])), h('td', null, String(v[3])));
            })));
      }
      var m = Math.round((Date.now() / 1000 - (r.generated || 0)) / 60);
      kids.push(h('div', { class: 'muted', style: 'font-size:11.5px;margin-top:8px' }, (codex ? 'Standard API estimates. Unpriced models count toward tokens only. Updated ' : 'At Claude API prices (a subscription does not pay it). Updated ') + (m < 1 ? 'now' : m + ' min ago') + (r.personal ? '.' : '; every 10 minutes. Heavy use = this week at least twice the others’ average.')));
      body.replaceChildren.apply(body, kids);
    }
    draw();
    var md = openModal({ title: r.personal ? 'My Codex usage' : provider + ' use per user', size: 'wide', body: body, foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Close')] });
  }

  // ------------------------------------------------------------------ palette
  function paletteItems() {
    var items = [];
    S.tabs.forEach(function (t) { items.push({ label: t.info.title, grp: 'tab', action: function () { activate(t); } }); });
    S.projects.forEach(function (p) {
      var n = p.name;
      items.push({ label: n + ': Sessions · Claude & Codex', grp: n, action: function () { claudeSessionsDialog(p); } });
      if (hasRemote(p)) {
        items.push({ label: n + ': ' + chatName(), grp: n, action: function () { openSession({ kind: 'chat', project: n }); } });
        items.push({ label: n + ': ' + chatName() + ', continue last chat', grp: n, action: function () { resumeLatest(n); } });
        agentItems(p, n + ': ').forEach(function (it) { if (!it.disabled) items.push(Object.assign({ grp: n }, it)); });
        items.push({ label: n + ': Claude, past chats…', grp: n, action: function () { pickClaudeSession(n, function (sid, title) { openSession({ kind: 'chat', project: n, resume: sid, title: 'Claude · ' + title }); }); } });
        items.push({ label: n + ': server terminal', grp: n, action: function () { openSession({ kind: 'shell', where: 'server', project: n }); } });
        items.push({ label: n + ': VS Code on server', grp: n, action: function () { openEditor(p, 'server'); } });
        items.push({ label: n + ': docker containers — logs, restart, ports', grp: n, action: function () { dockerDialog(p); } });
        items.push({ label: n + ': port forwarding', grp: n, action: function () { tunnelsDialog(p); } });
      }
      if (hasRemote(p) || p.deviceOnly || p.local) items.push({ label: n + ': starter message for new chats', grp: n, action: function () { starterDialog(p); } });
      projectTunnels(n).forEach(function (t) {
        items.push({ id: n + ': tunnel ' + t.name, label: n + ': ' + (t.on ? 'disconnect ' : 'connect ') + t.name + ' (localhost:' + t.localPort + ')', grp: n, action: function () { toggleTunnel(t); } });
      });
      if (p.localExists) {
        items.push({ label: n + ': local terminal', grp: n, action: function () { openSession({ kind: 'shell', where: 'local', project: n }); } });
        items.push({ label: n + ': VS Code, local folder', grp: n, action: function () { openEditor(p, 'local'); } });
      }
      p.commands.forEach(function (c) {
        var running = !!runningCmd(n, c.id);
        items.push({ id: n + ': command ' + c.id, label: n + ': ' + (running ? 'stop ' : 'run ') + c.name, grp: n, action: function () { runCommand(p, c); } });
      });
      if (hasRemote(p) || p.localExists) items.push({ label: n + ': files', grp: n, action: function () { openFiles(p); } });
      if (hasRemote(p) || p.localExists) items.push({ label: n + ': changes — review, commit', grp: n, action: function () { openSession({ kind: 'changes', project: n }); } });
      items.push({ label: n + ': git — changes, commit, pull, push', grp: n, action: function () { gitDialog(p); } });
      var gs = S.git[n];
      if (gs && gs.repos === 1) items.push({ id: n + ': switch branch', label: n + ': switch branch' + (gs.branch ? ' (now ' + gs.branch + ')' : '') + '…', grp: n, action: function () { branchPicker(p, gs.repo, gs.where, function () {}); } });
      items.push({ label: n + ': edit run commands', grp: n, action: function () { editCommands(p); } });
      items.push({ label: n + ': tasks', grp: n, action: function () { openTasks(n); } });
    });
    items.push({ label: 'Tasks — your to-do list', grp: 'app', action: function () { openTasks(); } });
    items.push({ label: 'Go to file…', grp: 'app', action: function () { setTimeout(function () { quickOpen(); }, 0); } });
    items.push({ label: chatName() + ' (no project, home folder)', grp: 'app', action: function () { openSession({ kind: 'chat' }); } });
    agentItems(null, '').forEach(function (it) { items.push(Object.assign({ grp: 'app' }, it, { label: it.label + ' (no project)' })); });
    items.push({ label: 'Sessions · Claude & Codex — all projects', grp: 'app', action: function () { claudeSessionsDialog(null); } });
    items.push({ label: 'Server terminal (home)', grp: 'app', action: function () { openSession({ kind: 'shell', where: 'server' }); } });
    items.push({ label: 'Local terminal (home)', grp: 'app', action: function () { openSession({ kind: 'shell', where: 'local' }); } });
    items.push({ label: 'Grid: all tabs side by side', grp: 'layout', action: gridAll });
    if (!compact()) {
      items.push({ label: 'Split right', grp: 'layout', action: function () { splitGroup(L.focused, 'right'); } });
      items.push({ label: 'Split down', grp: 'layout', action: function () { splitGroup(L.focused, 'bottom'); } });
    }
    items.push({ label: 'Single section', grp: 'layout', action: mergeAll });
    items.push({ label: 'Toggle sidebar', grp: 'layout', action: toggleWorkMode });
    items.push({ label: 'Add project…', grp: 'app', action: addManualProject });
    var notHere = (S.projects || []).filter(notSyncedHere);
    if (notHere.length) items.push({ label: 'Sync all projects to this computer… (' + notHere.length + ')', grp: 'app', action: function () { syncHereDialog(notHere); } });
    items.push({ label: 'History — what you did', grp: 'app', action: function () { historyDialog(); } });
    items.push({ label: 'AI usage — limits and cost', grp: 'app', action: usageDialog });
    items.push({ label: 'Settings', grp: 'app', action: settingsDialog });
    if (S.web && !standalone()) items.push({ label: 'Install as an app', grp: 'app', action: installApp });
    if (S.web) items.push({ label: 'Sign out', grp: 'app', action: logout });
    else items.push({ label: 'Quit (stop every terminal)', grp: 'app', action: quitApp });
    if (S.web) items = items.filter(function (it) { return !/local terminal|VS Code|port forwarding|\(localhost:/.test(it.label); });
    return items;
  }

  // Ctrl+P: go to a file of the project you are in (opens it in its Files tab)
  // The list is kept: shown at once, read again behind it (onFresh gets the new one), so new files appear.
  var fileLists = {};
  function projectFiles(name, onFresh) {
    var c = fileLists[name] || (fileLists[name] = { items: null, at: 0, job: null });
    if (c.items && Date.now() - c.at < 3000) return Promise.resolve(c.items);
    if (!c.job) {
      c.job = api('GET', 'files/' + encodeURIComponent(name) + '?fresh=1').then(function (d) {
        c.job = null;
        c.at = Date.now();
        c.items = (d.files || []).filter(function (f) { return !/\/$/.test(f); }).map(function (f) {
          return { f: f, low: f.toLowerCase(), base: f.lastIndexOf('/') + 1 };
        });
        return c.items;
      }, function (e) { c.job = null; throw e; });
    }
    if (!c.items) return c.job;
    c.job.then(function (items) { if (onFresh) onFresh(items); }, function () { /* the kept list stays */ });
    return Promise.resolve(c.items);
  }
  function recentFiles(name) {
    try { var r = JSON.parse(localStorage.getItem('sw-recent-files:' + name) || '[]'); return Array.isArray(r) ? r : []; } catch (e) { return []; }
  }
  function addRecentFile(name, path) {
    var r = [path].concat(recentFiles(name).filter(function (x) { return x !== path; })).slice(0, 50);
    try { localStorage.setItem('sw-recent-files:' + name, JSON.stringify(r)); } catch (e) { /* full */ }
  }
  // The best way to find q's letters in order in text.slice(from): { s: score, pos: [indexes] }, or null.
  // Letters in a row, and at the start of a word (after / _ - . space, or a capital), count more.
  function fuzzyAt(text, low, from, q, wantPos) {
    var n = low.length, m = q.length, i, j, k = from;
    for (i = 0; i < m; i++) { k = low.indexOf(q[i], k) + 1; if (!k) return null; }
    var prev = null, back = [];
    for (i = 0; i < m; i++) {
      var row = new Array(n).fill(-1), par = wantPos ? new Array(n) : null, best = -1, bestAt = -1;
      for (j = from + i; j < n; j++) {
        if (i && j - 2 >= from && prev[j - 2] > best) { best = prev[j - 2]; bestAt = j - 2; }
        if (low[j] !== q[i]) continue;
        var c = j > from ? text[j - 1] : '/';
        var bonus = 1 + (c === '/' ? 8 : /[_\-. ]/.test(c) ? 6 : /[a-z0-9]/.test(c) && /[A-Z]/.test(text[j]) ? 7 : 0);
        if (!i) { row[j] = bonus; continue; }
        var run = prev[j - 1] >= 0 ? prev[j - 1] + 6 : -1;
        if (run < 0 && best < 0) continue;
        row[j] = bonus + Math.max(run, best);
        if (par) par[j] = run >= best ? j - 1 : bestAt;
      }
      back.push(par);
      prev = row;
    }
    var at = -1;
    for (j = from; j < n; j++) if (prev[j] >= 0 && (at < 0 || prev[j] > prev[at])) at = j;
    if (at < 0) return null;
    var out = { s: prev[at], pos: [] };
    if (wantPos) for (i = m - 1; i >= 0; i--) { out.pos.unshift(at); at = i ? back[i][at] : -1; }
    return out;
  }
  // One word of the search on one file: its name first (same, starts with, has it, has its letters), then its path
  function matchWord(it, w, wantPos) {
    var at = -1, tier = 0, i, pos;
    if (w.indexOf('/') < 0) {
      at = it.low.indexOf(w, it.base);
      if (at === it.base) tier = it.low.length - it.base === w.length ? 6000 : it.low[at + w.length] === '.' ? 5500 : 5000;
      else if (at >= 0) tier = /[\/_\-. ]/.test(it.f[at - 1]) || (/[A-Z]/.test(it.f[at]) && /[a-z0-9]/.test(it.f[at - 1])) ? 4000 : 3000;
      else {
        var r = fuzzyAt(it.f, it.low, it.base, w, wantPos);
        if (r) { r.s += 2000; return r; }
      }
    }
    if (at < 0) { at = it.low.lastIndexOf(w); if (at >= 0) tier = at === 0 || it.f[at - 1] === '/' ? 1300 : 1000; }
    if (at < 0) return fuzzyAt(it.f, it.low, 0, w, wantPos);
    pos = [];
    if (wantPos) for (i = 0; i < w.length; i++) pos.push(at + i);
    return { s: tier, pos: pos };
  }
  // "main.go:12" → { words: ['main.go'], line: 12 }; words may come in any order, \ is /
  function parseFileQuery(q) {
    var m = /^(.*?)(?::(\d*))?(?::\d*)?$/.exec(q.trim());
    return { words: m[1].replace(/\\/g, '/').replace(/(^|\s)\.?\/+/g, '$1').toLowerCase().split(/\s+/).filter(Boolean), line: Number(m[2]) || 0 };
  }
  // Best files first: [{ f, pos }]. memo (an object kept while typing): a longer search only looks at
  // what the shorter one found, so 30,000 files stay fast.
  function findFiles(items, q, limit, recent, memo) {
    var words = parseFileQuery(q).words, key = words.join(' '), rank = {};
    if (!words.length) return [];
    (recent || []).forEach(function (f, i) { rank[f] = 300 - i; });
    var from = memo && memo.items === items && memo.key && key.indexOf(memo.key) === 0 ? memo.hits : items, hits = [], scored = [];
    from.forEach(function (it) {
      var s = 0;
      for (var i = 0; i < words.length; i++) {
        var r = matchWord(it, words[i], false);
        if (!r) return;
        s += r.s;
      }
      hits.push(it);
      scored.push({ it: it, s: s + (rank[it.f] || 0) });
    });
    if (memo) { memo.items = items; memo.key = key; memo.hits = hits; }
    scored.sort(function (a, b) {
      return b.s - a.s || (a.it.f.length - a.it.base) - (b.it.f.length - b.it.base) || a.it.f.length - b.it.f.length || (a.it.f < b.it.f ? -1 : 1);
    });
    return scored.slice(0, limit).map(function (x) {
      var pos = {};
      words.forEach(function (w) { matchWord(x.it, w, true).pos.forEach(function (p) { pos[p] = 1; }); });
      return { f: x.it.f, pos: pos };
    });
  }
  // a part of a found path, its matched letters marked
  function markHits(f, from, to, pos) {
    var out = [], i = from;
    while (i < to) {
      var j = i, on = !!pos[i];
      while (j < to && !!pos[j] === on) j++;
      out.push(on ? h('b', { class: 'hit' }, f.slice(i, j)) : f.slice(i, j));
      i = j;
    }
    return out;
  }
  function currentProject() {
    var n = S.active && S.active.info && S.active.info.spec.project;
    if (n && project(n)) return project(n);
    return S.projects.length === 1 ? S.projects[0] : null;
  }
  function quickOpen(p) {
    if (modalStack.length) {                          // Ctrl+P again: the next file, like VS Code
      var up = modalStack[modalStack.length - 1];
      if (up.next) up.next();
      return;
    }
    p = p || currentProject();
    if (!p) {                                         // which project? pick one first
      menuAt($('#btn-palette') || document.body, S.projects.map(function (x) { return { label: x.title || x.name, action: function () { quickOpen(x); } }; }));
      return;
    }
    var inp = h('input', { placeholder: 'Go to a file of ' + (p.title || p.name) + '…', autofocus: true, dir: 'auto', spellcheck: 'false' });
    var res = h('div', { class: 'results' }, h('div', { class: 'muted', style: 'padding:10px' }, 'Loading the file list…'));
    var files = null, shown = [], sel = 0, memo = {}, recent = recentFiles(p.name), LIMIT = 100;
    var now = S.active && S.active.isFiles && S.active.project === p.name && S.active.file ? S.active.file.path : '';
    var overlay = h('div', { class: 'overlay' }, h('div', { class: 'modal palette' }, inp, res));
    function render() {
      if (!files) return;
      var query = inp.value;
      if (parseFileQuery(query).words.length) shown = findFiles(files, query, LIMIT, recent, memo);
      else {                                          // nothing typed: the last opened files first
        var have = {}, top = {};
        files.forEach(function (it) { have[it.f] = 1; });
        shown = recent.filter(function (f) { return have[f] && f !== now && (top[f] = 1); });
        for (var k = 0; k < files.length && shown.length < LIMIT; k++) if (!top[files[k].f] && files[k].f !== now) shown.push(files[k].f);
        shown = shown.map(function (f) { return { f: f, pos: {} }; });
      }
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      res.replaceChildren.apply(res, shown.map(function (x, i) {
        var f = x.f, cut = f.lastIndexOf('/');
        return h('div', { class: 'res qo' + (i === sel ? ' sel' : ''), title: f, onmousemove: function () { if (sel !== i) { sel = i; mark(); } }, onclick: function () { run(i); } },
          SW.fileIcon ? SW.fileIcon(f.slice(cut + 1), false) : null, h('span', { class: 'qo-name' }, markHits(f, cut + 1, f.length, x.pos)), h('span', { class: 'qo-dir' }, cut > 0 ? markHits(f, 0, cut, x.pos) : ''));
      }));
      if (!shown.length) res.append(h('div', { class: 'muted', style: 'padding:10px' }, 'No such file'));
    }
    function mark() {
      Array.prototype.forEach.call(res.children, function (c, i) { c.classList.toggle('sel', i === sel); });
      if (res.children[sel]) res.children[sel].scrollIntoView({ block: 'nearest' });
    }
    function close() { var i = modalStack.indexOf(rec); if (i >= 0) modalStack.splice(i, 1); overlay.remove(); }
    function run(i) {
      var f = shown[i] && shown[i].f, line = parseFileQuery(inp.value).line;
      close();
      if (!f) { if (S.active) S.active.focus(); return; }
      openSession({ kind: 'files', project: p.name }).then(function (t) {
        if (t && t.openAt) return t.openAt(f, line).then(function () { if (!line && t.edit && !document.body.classList.contains('touch')) t.edit(); });
      }).catch(fail);
    }
    function step(d) { if (shown.length) { sel = (sel + d + shown.length) % shown.length; mark(); } }
    var rec = { close: function () { close(); if (S.active) S.active.focus(); }, next: function () { step(1); } };
    inp.addEventListener('input', function () { sel = 0; render(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
    });
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) rec.close(); });
    modalStack.push(rec);
    $('#modal-root').append(overlay);
    function fresh(f) {                               // keep the chosen row when the new list comes
      if (modalStack.indexOf(rec) < 0) return;
      var keep = shown[sel] && shown[sel].f;
      files = f;
      render();
      var i = shown.findIndex(function (x) { return x.f === keep; });
      if (i > 0 && i !== sel) { sel = i; mark(); }
    }
    projectFiles(p.name, fresh).then(function (f) { files = f; render(); })
      .catch(function (e) { res.replaceChildren(h('div', { class: 'add-err', style: 'margin:10px' }, e.message)); });
    setTimeout(function () { inp.focus(); }, 20);
  }

  function openPalette() {
    if (modalStack.length) return;
    var all = paletteItems();
    var inp = h('input', { placeholder: 'Type a project, tab or command…', autofocus: true, dir: 'auto' });
    var res = h('div', { class: 'results' });
    var shown = [], sel = 0;
    var overlay = h('div', { class: 'overlay' }, h('div', { class: 'modal palette' }, inp, res));
    function render() {
      var q = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      var hits = all.filter(function (it) {
        var hay = (it.label + ' ' + it.grp).toLowerCase();
        return q.every(function (w) { return hay.indexOf(w) >= 0; });
      });
      // starred first (in their usual order), then the rest
      var top = starSort('cmd', hits.filter(function (it) { return it.grp !== 'tab' && isStarred(starKey('cmd', it)); }));
      shown = top.concat(hits.filter(function (it) { return top.indexOf(it) < 0; })).slice(0, 80);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      var drag = top.length > 1;
      res.replaceChildren.apply(res, shown.map(function (it, i) {
        var onTop = i < top.length;
        var row = h('div', { class: 'res' + (i === sel ? ' sel' : '') + (onTop ? ' starred' : '') + (i === top.length - 1 && i < shown.length - 1 ? ' last-star' : ''),
          'data-star': onTop ? starKey('cmd', it) : null,
          onmousemove: function () { if (sel !== i && !document.body.classList.contains('star-drag')) { sel = i; mark(); } },
          onclick: function () { if (!justDragged()) run(i); } },
          onTop && drag ? h('span', { class: 'grip', title: 'Drag to reorder' }) : null,
          it.label, h('span', { class: 'grp' }, it.grp),
          it.grp !== 'tab' ? starBtn(starKey('cmd', it), function () { render(); setTimeout(function () { inp.focus(); }, 0); }) : h('span', { class: 'star none' }));
        if (onTop && drag) dragStar(row, res, function (keys) { setStarOrder(keys); render(); setTimeout(function () { inp.focus(); }, 0); });
        return row;
      }));
      if (!shown.length) res.append(h('div', { class: 'muted', style: 'padding:10px' }, 'Nothing found'));
    }
    function mark() {
      Array.prototype.forEach.call(res.children, function (c, i) { c.classList.toggle('sel', i === sel); });
      if (res.children[sel]) res.children[sel].scrollIntoView({ block: 'nearest' });
    }
    function close() { var i = modalStack.indexOf(rec); if (i >= 0) modalStack.splice(i, 1); overlay.remove(); }
    function run(i) { var it = shown[i]; close(); if (it) it.action(); else if (S.active) S.active.focus(); }
    var rec = { close: function () { close(); if (S.active) S.active.focus(); } };
    inp.addEventListener('input', function () { sel = 0; render(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
    });
    overlay.addEventListener('mousedown', function (e) { if (e.target === overlay) rec.close(); });
    modalStack.push(rec);
    $('#modal-root').append(overlay);
    render();
    setTimeout(function () { inp.focus(); }, 20);
  }

  function newTabMenu(anchor) {
    var items = [];
    var cur = S.active && S.active.info.spec.project ? project(S.active.info.spec.project) : project(L.lastProject || '');
    if (cur) {
      items.push({ header: cur.name });
      items.push({ label: 'New chat', action: function () { chatMenu(cur, anchor || (L.focused ? L.focused.bar : $('#layout'))); } });
      if (hasRemote(cur) || cur.localExists) items.push({ label: 'Files', action: function () { openFiles(cur); } });
      if (hasRemote(cur)) items.push({ label: 'Server terminal', action: function () { openSession({ kind: 'shell', where: 'server', project: cur.name }); } });
      if (cur.localExists) items.push({ label: 'Local terminal', action: function () { openSession({ kind: 'shell', where: 'local', project: cur.name }); } });
    }
    items.push({ label: 'Tasks', action: function () { openTasks(); } });
    items.push({ header: 'Home' });
    if (!cur) items.push({ label: 'New chat', action: function () { chatMenu(null, anchor || (L.focused ? L.focused.bar : $('#layout'))); } });
    items.push({ label: 'Server terminal', disabled: !serverReady(), action: function () { openSession({ kind: 'shell', where: 'server' }); } });
    items.push({ label: 'Local terminal', action: function () { openSession({ kind: 'shell', where: 'local' }); } });
    items.push('-');
    items.push({ label: 'Everything…', k: 'Ctrl+Shift+P', action: openPalette });
    items = webItems(items);
    if (anchor) menuAt(anchor, items);
    else { var r = (L.focused ? L.focused.bar : $('#layout')).getBoundingClientRect(); showMenu(r.left + 8, r.bottom + 4, items); }
  }

  // ------------------------------------------------------------------ keyboard
  function inTerminal() {                             // typing in it, not only "its tab is the active one"
    var a = document.activeElement;
    return !!(S.active && S.active.term && a && a.classList && a.classList.contains('xterm-helper-textarea'));
  }
  function isGlobalShortcut(e) {
    if (e.isComposing || e.keyCode === 229) return false;      // on-screen keyboards (Android), IME input
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyP') return true;
    // Ctrl+P = go to file — except in a terminal, where the shell uses it (previous command)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.code === 'KeyP' || (!e.code && /^p$/i.test(e.key))) && !inTerminal()) return true;
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      if (/^Digit[1-9]$/.test(e.code)) return true;
      if (['KeyT', 'KeyW', 'KeyF', 'KeyZ', 'KeyG', 'KeyM', 'Backslash', 'Minus', 'PageUp', 'PageDown'].indexOf(e.code) >= 0) return true;
    }
    return false;
  }

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (menuEl) { closeMenu(); e.preventDefault(); return; }
      // Let the settings search clear its query before closing the dialog.
      if (e.target && e.target.classList && e.target.classList.contains('set-search') && e.target.value) return;
      if (modalStack.length) { modalStack[modalStack.length - 1].close(); e.preventDefault(); return; }
    }
    if (!isGlobalShortcut(e)) return;
    var plainP = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.code === 'KeyP' || (!e.code && /^p$/i.test(e.key)));
    // a dialog taken off the screen without being closed must not block the shortcuts for good
    if (modalStack.length && !$('#modal-root').children.length) modalStack.length = 0;
    if (modalStack.length && !plainP && !(e.ctrlKey && e.code === 'KeyP')) return;
    e.preventDefault();
    e.stopPropagation();
    var gt = L.focused ? L.focused.tabs : S.tabs;
    var idx = gt.indexOf(S.active);
    if (plainP) quickOpen();
    else if (e.code === 'KeyP') openPalette();
    else if (e.code === 'Backslash') splitGroup(L.focused, 'right');
    else if (e.code === 'Minus') splitGroup(L.focused, 'bottom');
    else if (e.code === 'KeyZ') toggleZoom(L.focused);
    else if (e.code === 'KeyM') toggleWorkMode();
    else if (e.code === 'KeyG') { if (L.groups.length > 1) focusGroup(L.groups[(L.groups.indexOf(L.focused) + 1) % L.groups.length]); }
    else if (e.code === 'KeyT') newTabMenu();
    else if (e.code === 'KeyW') { if (S.active) closeTab(S.active); }
    else if (e.code === 'KeyF') { if (S.active) S.active.toggleComposer(); }
    else if (e.code === 'PageUp') { if (gt.length) activate(gt[(idx - 1 + gt.length) % gt.length]); }
    else if (e.code === 'PageDown') { if (gt.length) activate(gt[(idx + 1) % gt.length]); }
    else {
      var n = Number(e.code.slice(5)) - 1;
      if (e.code === 'Digit9') n = gt.length - 1;
      if (gt[n]) activate(gt[n]);
    }
  }, true);

  // ------------------------------------------------------------------ status
  function setDot(id, cls, title) { var el = $(id); el.className = 'dot ' + cls; el.title = title; }

  function refreshStatus(force) {
    return api('GET', 'status' + (force ? '?force=1' : '')).then(function (st) {
      S.status = st;
      var srv = S.server.configured ? S.server.user + '@' + S.server.host + ':' + S.server.port : '';
      if (st.ssh === 'ok') setDot('#st-ssh', 'ok', 'Server: connected (' + srv + ')');
      else if (st.ssh === 'err') setDot('#st-ssh', 'err', 'Server: cannot connect — ' + (st.sshError || ''));
      else if (st.ssh === 'unconfigured') setDot('#st-ssh', 'warn', 'Server: not configured — run simabworkspace setup');
      else setDot('#st-ssh', 'busy', 'Server: checking…');
      var synced = S.projects.filter(function (p) { return p.source === 'mutagen'; });
      var bad = synced.filter(function (p) { return p.sync && (p.sync.state === 'err' || p.sync.state === 'warn'); }).length;
      if (!st.daemon) setDot('#st-sync', 'warn', 'Sync: stopped — run simabworkspace reconnect');
      else if (bad) setDot('#st-sync', 'err', 'Sync: ' + plural(bad, 'project') + ' with problems');
      else setDot('#st-sync', 'ok', 'Sync: ' + plural(synced.length, 'project') + ' in sync');
    }).catch(function () { setDot('#st-ssh', '', 'Server: unknown'); });
  }

  function refreshProjects() {
    var gen = S.projGen || 0;
    return api('GET', 'projects').then(function (d) {
      if ((S.projGen || 0) !== gen) return;        // stale: asked before a group / order change landed
      if (d.shared && S.settings) Object.assign(S.settings, d.shared);   // stars / chat defaults set on another device
      var key = JSON.stringify(d.projects);
      if (key !== S.projectsKey) {
        S.projectsKey = key;
        var wasMoving = S.moving || {};
        S.moving = {};
        d.projects.forEach(function (p) {
          var pr = p.sync && p.sync.progress;
          if (pr) S.moving[p.name] = true;
          else if (wasMoving[p.name] && p.sync && p.sync.state === 'ok') {
            toast(p.name + ': sync finished — everything is copied', 'ok', { timeout: 8000 });
            notify('Sync finished', p.name);
          }
          // notify once when sync transitions into an error state
          var prev = (S.syncStates || {})[p.name];
          var pk = p.sync && p.sync.pausedSince;
          if (pk && (S.pausedSeen || {})[p.name] !== pk) {
            (S.pausedSeen = S.pausedSeen || {})[p.name] = pk;
            var mins = Math.max(1, Math.round((Date.now() / 1000 - pk) / 60));
            toast(p.name + ': sync paused for ' + mins + ' min — nothing is copied between this computer and the server' +
              (p.sync.guard ? ' (' + p.sync.guard.reason + ')' : ''), 'err', { sticky: true, onclick: (function (q) { return function () { syncDetails(q); }; })(p) });
            notify('Sync still paused', p.name + ': paused for ' + mins + ' min');
          }
          var gk = p.sync && p.sync.guard ? p.sync.guard.t : 0;
          if (gk && (S.guardSeen || {})[p.name] !== gk) {
            (S.guardSeen = S.guardSeen || {})[p.name] = gk;
            toast(p.name + ': sync paused — ' + p.sync.guard.reason + ' (click for details)', 'err', { sticky: true, onclick: (function (q) { return function () { syncDetails(q); }; })(p) });
            notify('Sync paused', p.name + ': ' + p.sync.guard.reason);
          } else if (p.sync && p.sync.state === 'err' && prev && prev !== 'err' && !gk) {
            toast(p.name + ': sync ' + (p.sync.label || 'disconnected') + ' — open Sync details to reconnect', 'err', { timeout: 10000 });
          }
        });
        S.syncStates = {};
        d.projects.forEach(function (p) { if (p.sync) S.syncStates[p.name] = p.sync.state; });
        S.projects = d.projects;
        renderProjects();
        repaintTabs();
        if (!S.tabs.length) renderEmpty();
        refreshStatus(false);
      }
    }).catch(function () {});
  }

  // ------------------------------------------------------------------ empty state
  function renderEmpty() {
    // what to do from here — buttons, so it works without a keyboard (phone, tablet)
    var hint = $('#empty-hint'), acts = $('#empty-actions');
    if (hint && acts) {
      var small = compact() || TOUCH.matches;
      hint.replaceChildren.apply(hint, small ? ['Open a project to start.']
        : ['Pick a project on the left, or press ', h('kbd', null, 'Ctrl+Shift+P'), '.']);
      acts.replaceChildren.apply(acts, [
        compact() ? h('button', { class: 'btn primary', onclick: openDrawer }, '☰  Projects') : null,
        S.projects.length ? null : h('button', { class: 'btn' + (compact() ? '' : ' primary'), onclick: addManualProject }, '+ Add project'),
        small ? h('button', { class: 'btn', onclick: openPalette }, '⌕  Search') : null
      ].filter(Boolean));
    }
    var box = $('#restore-box');
    var last = S.lastTabs || [];
    if (!S.tabs.length && last.length) {
      box.classList.remove('hidden');
      box.replaceChildren(h('button', { class: 'btn', title: last.map(function (t) { return t.title; }).join('\n'), onclick: function () { restoreTabs(last); } },
        'Reopen last session · ' + plural(last.length, 'tab')));
    } else box.classList.add('hidden');
  }

  function restoreTabs(list) {
    $('#empty').classList.add('hidden');
    var chain = Promise.resolve();
    list.forEach(function (sp, i) {
      chain = chain.then(function () {
        if (sp.kind === 'docker' && sp.action === 'rebuild') return null;
        var spec = { kind: sp.kind, where: sp.where, project: sp.project, cmdId: sp.cmdId, title: sp.title, claudeMode: sp.kind === 'claude' ? 'continue' : 'new' };
        if (sp.kind === 'docker') { spec.container = sp.container; spec.action = sp.action; }
        if ((sp.kind === 'chat' || sp.kind === 'claude') && sp.resume) spec.resume = sp.resume;
        if (sp.kind === 'chat' && sp.relay) spec.relay = sp.relay;
        if (sp.kind === 'chat' && sp.watch) spec.watch = true;      // the same Claude on the server, if it still works
        if (sp.kind === 'chat' && sp.agent) { spec.agent = sp.agent; spec.agentName = sp.agentName; spec.dev = sp.dev; }   // opencode, … (agents.js)
        return openSession(spec, { background: i > 0 });
      });
    });
  }

  // ------------------------------------------------------------------ sidebar resize + work mode
  (function () {
    var w = Number(localStorage.getItem('sw-side')) || 230;
    document.documentElement.style.setProperty('--side', w + 'px');
    var rz = $('#resizer');
    // pointer events: mouse, touch (tablet) and pen alike
    onDrag(rz, function () {
      rz.classList.add('drag');
      return {
        move: function (e) {
          var side = $('#sidebar'), left = side ? side.getBoundingClientRect().left : 0;
          w = Math.max(170, Math.min(480, e.clientX - left));
          document.documentElement.style.setProperty('--side', w + 'px');
        },
        up: function () {
          rz.classList.remove('drag');
          localStorage.setItem('sw-side', String(w));
          fitAll();
        }
      };
    });
  })();

  // Small screens: the sidebar is a drawer over the workspace, one section at a time.
  var COMPACT = window.matchMedia ? window.matchMedia('(max-width: 760px)') : { matches: false };
  var TOUCH = window.matchMedia ? window.matchMedia('(pointer: coarse)') : { matches: false };
  function compact() { return !!COMPACT.matches; }
  function openDrawer() {
    document.body.classList.add('side-open');
    if (!$('#side-backdrop')) {
      var b = h('div', { id: 'side-backdrop', onclick: closeDrawer });
      document.body.append(b);
    }
  }
  function closeDrawer() {
    document.body.classList.remove('side-open');
    var b = $('#side-backdrop');
    if (b) b.remove();
  }
  function applyCompact() {
    document.body.classList.toggle('compact', compact());
    document.body.classList.toggle('touch', !!TOUCH.matches);
    if (!S.tabs.length) renderEmpty();
    if (compact()) {
      if (L.groups.length > 1) mergeAll();
    } else closeDrawer();
  }

  function setWorkMode(on) {
    document.body.classList.toggle('work-mode', on);
    localStorage.setItem(wkey('sw-work'), on ? '1' : '0');
    fitAll();
    setTimeout(fitAll, 120);
  }
  function toggleWorkMode() { setWorkMode(!document.body.classList.contains('work-mode')); }

  function serverTerminal() { return openSession({ kind: 'shell', where: 'server', title: 'Server terminal' }); }
  function serverFiles() { return openSession({ kind: 'files', title: 'Files · server' }); }
  function openTasks(project) { return window.SWTasks ? window.SWTasks.open(project) : Promise.resolve(null); }
  function taskCount(project) { var n = window.SWTasks ? window.SWTasks.openCount(project) : 0; return n ? n + ' open' : ''; }

  // work that the other computers cannot see yet: files not committed / commits not pushed, on a project
  // that is on more than one computer (or this computer's own server copy)
  function pendingWork() {
    return (S.projects || []).filter(function (p) {
      var g = S.git && S.git[p.name];
      return g && (g.changes || g.ahead) && (p.copyOf || (p.pcs || []).length > 1);
    }).map(function (p) {
      var g = S.git[p.name];
      return { p: p, text: p.name + ': ' + [g.changes ? plural(g.changes, 'file') + ' not committed' : '', g.ahead ? plural(g.ahead, 'commit') + ' not pushed' : ''].filter(Boolean).join(', ') };
    });
  }
  function reloadPage() { S.leaving = true; location.reload(); }      // our own reloads never ask
  function quitApp() {
    var pend = pendingWork();
    if (pend.length) {
      var md = openModal({ title: 'Your other computers will not see this work', body: [
        h('div', { class: 'muted', style: 'margin-bottom:8px' }, 'Commit and push it first, then pull on the other computer (or use Sync → Computers there).'),
        h('ul', { class: 'sy-issues' }, pend.map(function (x) {
          return h('li', { class: 'warn' }, x.text, ' ', h('a', { href: '#', onclick: function (e) { e.preventDefault(); md.close(); gitDialog(x.p); } }, 'Git…'));
        }))],
        foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Cancel'), h('span', { class: 'grow' }),
          h('button', { class: 'btn danger', onclick: function () { md.close(); quitNow(); } }, 'Quit anyway')] });
      return;
    }
    quitNow();
  }
  function quitNow() {
    confirmDlg('Quit? Every terminal, Claude chat and running command is stopped. (Closing the window instead keeps them running.)', 'Quit', true).then(function (ok) {
      if (!ok) return;
      api('POST', 'quit').catch(function () {}).then(function () {
        S.tabs.forEach(function (t) { t.closed = true; });
        S.leaving = true;
        document.body.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty-inner' }, h('p', { class: 'empty-title' }, 'Stopped'), h('p', { class: 'muted' }, 'Run simabworkspace gui to start again.'))));
        setTimeout(function () { window.close(); }, 400);
      });
    });
  }

  // any script error is shown instead of failing silently — and written to the app's log, so a
  // problem on a phone or tablet can be found without a screenshot
  var lastErr = '', reported = {}, nReported = 0;
  function reportClientError(msg, where, stack) {
    var key = msg + '|' + where;
    if (reported[key] || nReported >= 20) return;
    reported[key] = 1;
    nReported++;
    api('POST', 'client-error', { message: String(msg).slice(0, 500), where: String(where || '').slice(0, 200),
      stack: String(stack || '').slice(0, 2000), page: location.pathname, ua: navigator.userAgent || '',
      size: (window.innerWidth || 0) + 'x' + (window.innerHeight || 0) }).catch(function () {});
  }
  window.addEventListener('error', function (e) {
    var msg = (e && e.message) || 'error';
    if (/ResizeObserver/.test(msg)) return;
    var where = e.filename ? e.filename.split('/').pop() + ':' + e.lineno + ':' + (e.colno || 0) : '';
    reportClientError(msg, where, e.error && e.error.stack);
    if (msg === lastErr) return;
    lastErr = msg;
    toast('Error: ' + msg + (where ? ' (' + where + ')' : ''), 'err', { timeout: 15000 });
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    if (r && r.status) return;                     // an API answer (shown where it was asked for)
    reportClientError((r && r.message) || String(r), 'promise', r && r.stack);
  });

  // ------------------------------------------------------------------ updates
  function checkUpdate(force) {
    api('GET', 'update' + (force ? '?force=1' : '')).then(function (u) {
      S.update = u;
      var el = $('#update-note');
      el.classList.toggle('hidden', !u.available);
      if (u.available) {
        el.textContent = 'Update to ' + u.latest;
        if (!S.updateToasted) { S.updateToasted = true; toast('Simab Workspace ' + u.latest + ' is available', 'ok', { timeout: 8000, onclick: updateDialog }); }
      }
      if (force && !u.available) toast(u.error ? 'Could not check: ' + u.error : 'Up to date (' + u.current + ')', u.error ? 'warn' : 'ok');
    }).catch(function () {});
  }

  function updateDialog() {
    var u = S.update || {};
    function install(interrupt) {
      go.disabled = true; go.textContent = 'Downloading…';
      api('POST', 'update', { interruptCodex: interrupt }).then(function (d) {
        if (d.activeCodex) {
          go.disabled = false; go.textContent = 'Update now';
          return confirmDlg('Codex is busy in ' + d.activeCodex + ' chat(s). Restarting can interrupt work and discard queued messages. Cancel to wait for completion.', 'Update anyway', true)
            .then(function (ok) { if (ok) install(true); });
        }
        md.close(); waitForRestart(d.version);
      })
        .catch(function (e) { go.disabled = false; go.textContent = 'Update now'; fail(e); });
    }
    var go = h('button', { class: 'btn primary', onclick: function () { install(false); } }, 'Update now');
    var md = openModal({ title: 'Update to ' + u.latest, body: [
      h('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:10px' }, 'You have ' + u.current + '. The update downloads and installs here, then the app restarts and this window reloads. Open terminals restart. Saved chats reopen after the update. Finish active work first.'),
      h('pre', { class: 'tool-pre', style: 'max-height:300px' }, (u.notes || '').replace(/```/g, '').trim() || '—'),
      u.url ? h('a', { href: u.url, target: '_blank', style: 'font-size:12px;color:var(--accent)' }, 'Release page') : null],
      foot: [h('button', { class: 'btn', onclick: function () { md.close(); } }, 'Later'), go] });
  }

  function waitForRestart(version) {
    S.tabs.forEach(function (t) { t.closed = true; });
    var box = h('div', { class: 'empty stale' }, h('div', { class: 'empty-inner' }, h('p', { class: 'empty-title' }, 'Updating to ' + version + '…'), h('p', { class: 'muted' }, 'The app restarts; this window reloads by itself.')));
    document.body.append(box);
    var tries = 0;
    (function poll() {
      tries++;
      fetch('/api/ping', { headers: { 'X-Token': token } }).then(function (r) { return r.json(); }).then(function (d) {
        if (d && d.version === version) reloadPage(); else setTimeout(poll, 1000);
      }).catch(function () { if (tries < 90) setTimeout(poll, 1000); else box.querySelector('.muted').textContent = 'The app did not come back — run: simabworkspace gui'; });
    })();
  }

  // ------------------------------------------------------------------ shared with chat.js
  window.SW = {
    projectFiles: projectFiles, findFiles: findFiles, parseFileQuery: parseFileQuery, markHits: markHits, recentFiles: recentFiles, addRecentFile: addRecentFile,
    // a recorded piece of voice → text with the active translation provider (voice.js Cloud)
    voicePost: function (blob, lang) {
      return fetch('/api/translate/voice?lang=' + encodeURIComponent(lang || ''), { method: 'POST', credentials: 'same-origin',
        headers: { 'X-Token': token, 'X-SW': '1', 'Content-Type': blob.type || 'audio/webm' }, body: blob })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
          return d.text || '';
        }); });
    },
    actionIcon: actionIcon, providerIcon: providerIcon, usageDialog: usageDialog, limitRows: limitRows,
    h: h, api: api, toast: toast, fail: fail, S: S, faNum: faNum, token: token, project: project,
    togglePin: function (tab) { setTabStyle(tab, { pin: !tabPrefs(tab).pin }); },
    closeTab: closeTab, renderProjects: renderProjects, refreshProjects: refreshProjects, activate: activate, nestTab: nestTab, setupDrag: setupDrag, isGlobalShortcut: isGlobalShortcut,
    confirmDlg: confirmDlg, promptDlg: promptDlg, openModal: openModal, openSession: openSession, showMenu: showMenu, renameTab: renameTab, renderTitle: renderTitle,
    notify: notify, sound: sound, dockApproval: dockApproval, undockApproval: undockApproval, clearApprovalDock: clearApprovalDock, pickClaudeSession: pickClaudeSession, layoutItemsFor: layoutItems, tabEl: tabEl, viewImage: viewImage,
    claudeInTerminal: claudeInTerminal, fullLocal: fullLocal, projectColor: projectColor, openTasks: openTasks, serverTerminal: serverTerminal, serverFiles: serverFiles,
    pushedNotice: pushedNotice, pendingWork: pendingWork, quitApp: quitApp, gitCode: gitCode, diffEl: diffEl, parseConflicts: parseConflicts, mergeText: mergeText, gitDialog: gitDialog, branchPicker: branchPicker, serverFolderDialog: serverFolderDialog, starterDialog: starterDialog,
    claudeSessionsDialog: claudeSessionsDialog, claudeStop: claudeStop, claudeTakeOver: claudeTakeOver, runningConv: runningConv, refreshRunning: refreshRunning,
    historyDialog: historyDialog, settingsDialog: function () { settingsDialog(); }, healthDialog: function () { return healthDialog(); },
    moveToNewWindow: moveToNewWindow, moveToWindow: moveToWindow, syncTabs: syncTabs, wid: function () { return WID; }, heartbeat: heartbeat, reportError: function (m, w, st) { reportClientError(m, w, st); }, saveLayout: function () { saveLayout(); }
  };

  // ------------------------------------------------------------------ boot
  // Keep the original question card in its chat. Its handlers own the answers,
  // translation, step navigation and request ID, even when the chat is inactive.
  function floatQuestions(host, current, refresh) {
    var copies = new WeakMap(), previous;
    function sync(parent, nodes, tab, card) {
      Array.prototype.forEach.call(nodes, function (source, i) {
        var copy = copies.get(source);
        if (!copy) {
          if (!source.tagName) copy = document.createTextNode(source.textContent);
          else {
            var tag = source.tagName.toLowerCase();
            copy = h(['button', 'input', 'span', 'b', 'div', 'br'].includes(tag) ? tag : 'span');
            function live() {
              return tab === current() && S.tabs.includes(tab) && Object.values(tab.perms || {}).includes(card) &&
                card.contains(source) && !source.disabled && !card.contains(source.closest('.hidden'));
            }
            if (tag === 'button') copy.addEventListener('click', function () {
              if (!live()) return;
              source.click();
              refresh();
            });
            if (tag === 'input') {
              copy.addEventListener('input', function () {
                if (!live()) return;
                source.value = copy.value;
                source.dispatchEvent(new Event('input', { bubbles: true }));
              });
              copy.addEventListener('keydown', function (event) {
                if (event.key !== 'Enter' || event.isComposing || !live()) return;
                event.preventDefault();
                source.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                refresh();
              });
            }
          }
          copies.set(source, copy);
        }
        if (source.tagName) {
          copy.className = source.className;
          ['dir', 'placeholder', 'title'].forEach(function (name) {
            var value = source.getAttribute(name);
            if (value) copy.setAttribute(name, value);
          });
          copy.disabled = source.disabled;
          if (source.tagName === 'INPUT' && copy.value !== source.value) copy.value = source.value;
          sync(copy, source.childNodes, tab, card || source);
        } else if (copy.textContent !== source.textContent) copy.textContent = source.textContent;
        if (parent.childNodes[i] !== copy) parent.insertBefore(copy, parent.childNodes[i] || null);
      });
      while (parent.childNodes.length > nodes.length) parent.lastChild.remove();
    }
    return function (tab) {
      var cards = Object.values(tab && tab.perms || {}).filter(function (card) {
        return card && card.classList && card.classList.contains('q-card') && !card.classList.contains('done');
      });
      host.hidden = !cards.length;
      if (previous !== tab) { host.replaceChildren(); previous = tab; }
      sync(host, cards, tab, null);
      return cards.length > 0;
    };
  }

  function floatMessage(el, mine) {
    var parts = [];
    if (mine) {
      var original = el.querySelector('.ufa') || el.querySelector('.ubody');
      if (original) parts.push(original.textContent);
      // Image thumbnails are rendered separately from the message text.
      var images = el.querySelector('.uimg');
      if (images) parts.push(images.textContent);
      Array.prototype.forEach.call(el.querySelectorAll('.file-sent'), function (file) { parts.push(file.textContent); });
    } else {
      // Only top-level answer blocks. Tool output and reasoning share the same group.
      Array.prototype.forEach.call(el.children, function (block) {
        if (block.classList.contains('live-text')) block = block.querySelector('.md') || block;
        if (!block.classList.contains('md') && !block.classList.contains('live-text')) return;
        if (!block.children.length) parts.push(block.textContent);
        else Array.prototype.forEach.call(block.children, function (line) {
          if (line.tagName === 'BUTTON') return;
          if (/^(UL|OL)$/.test(line.tagName)) {
            Array.prototype.forEach.call(line.children, function (li) { parts.push('• ' + li.textContent); });
          } else parts.push(line.textContent);
        });
      });
    }
    var clean = parts.join('\n').replace(/data:[\w.+/-]+;base64,[\w+/=-]+/gi, '[Attachment]')
      .replace(/[A-Za-z0-9+/=_-]{180,}/g, '[Attachment]').trim();
    return clean.length > 4000 ? '…\n' + clean.slice(-4000) : clean;
  }

  function floatingStatus(tab) {
    var flags = tab.el.classList;
    if (tab.perms && Object.keys(tab.perms).length || flags.contains('bell')) return 'Attention';
    if (tab.busy || flags.contains('busy')) return 'Working';
    if (tab.floatResult && tab.floatResult.error) return 'Error';
    if (flags.contains('done') || tab.floatResult) return 'Done';
    if (flags.contains('activity')) return 'New';
    return tab.conn || tab.info.spec.kind;
  }

  function floatDetails(tab, number) {
    var name = tab.info.spec.project || '', hash = 0;
    for (var i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    var result = tab.floatResult, start = tab.turnStart || 0;
    var card = Object.values(tab.perms || {}).find(function (c) { return c && c.querySelector && c.querySelector('.q-text'); });
    var question = card && card.querySelector('.q-text');
    var text = question ? question.textContent : tab.busy ? tab.phaseText : result && result.summary;
    return { face: name ? hash % 6 + 1 : number, start: start, end: result ? result.at : 0,
      unread: tab.floatUnread || 0, question: !!question,
      note: String(text || '').replace(/[a-zA-Z0-9+/=_-]{100,}/g, '…').slice(0, 140) };
  }

  function floatTime(details) {
    if (!details.start && !details.end) return '';
    var seconds = Math.max(0, Math.floor((Date.now() - (details.start || details.end)) / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + (details.start ? '' : ' ago');
  }

  var floatingWindow, floatOverview;
  function desktopFloat() {
    return !S.web && /Linux/.test(navigator.platform || '') && !/Android/.test(navigator.userAgent || '');
  }

  async function floatTabs() {
    if (floatingWindow && !floatingWindow.closed) return floatingWindow.focus();
    var win, marker;
    if (desktopFloat()) {
      marker = Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
      var left = screen.availLeft + Math.max(0, screen.availWidth - 390);
      var top = screen.availTop + Math.max(0, screen.availHeight - 500);
      win = window.open('', '_blank', 'popup,width=370,height=480,left=' + left + ',top=' + top);
      if (!win) throw new Error('Allow pop-ups to open floating tabs');
    } else {
      win = await window.documentPictureInPicture.requestWindow({ width: 370, height: 480 });
    }
    floatingWindow = win;
    var doc = win.document, selected = S.active, previous = '', preview = '';
    var rail = false, numbers = new WeakMap(), serial = 0, sent = '', updating = false;
    var panelHeight = 0;
    function fitOverview(height) {
      if (panelHeight === height) return;
      panelHeight = height;
      syncRail();
    }
    var collapseTimer;
    function cancelCollapse() {
      clearTimeout(collapseTimer);
      doc.body.classList.remove('leaving');
    }
    function number(tab) {
      if (!numbers.has(tab)) numbers.set(tab, ++serial);
      return numbers.get(tab);
    }
    async function waitForTab() {
      while (rail && !win.closed) {
        try {
          var event = await api('POST', 'float-tabs', { marker: marker, action: 'wait' });
          if (event.closed || win.closed) { rail = false; return; }
          if (event.selected) cancelCollapse();
          if (event.selected === -1) { showBoard(true); continue; }
          if (event.selected === -2) { showBoard(false); continue; }
          if (event.selected) {
            showChat();
            var tab = S.tabs.find(function (t) { return number(t) === event.selected; });
            if (tab && tab !== selected) { selected = tab; preview = ''; refresh(); }
          }
        } catch (_) { await new Promise(function (resolve) { setTimeout(resolve, 1500); }); }
      }
    }
    function syncRail() {
      if (!rail || updating) return;
      var rows = S.tabs.map(function (t) {
        return [number(t), [t.info.spec.project, t.info.title].filter(Boolean).join(' · ').slice(0, 240),
          String(floatingStatus(t)), t === selected, floatDetails(t, number(t))];
      });
      if (rows.length && panelHeight) rows[0][4].panelHeight = panelHeight;
      var signature = JSON.stringify(rows);
      if (signature === sent) return;
      updating = true;
      api('POST', 'float-tabs', { marker: marker, action: 'update', rows: rows }).then(function () {
        sent = signature;
      }).catch(function () {}).finally(function () { updating = false; });
    }
    doc.title = marker ? 'Simab Float ' + marker : 'Workspace tabs';
    if (marker) {
      api('POST', 'float-tabs', { marker: marker }).catch(function () { return {}; }).then(function (result) {
        if (win.closed || win.document !== doc) return;
        doc.title = 'Workspace tabs';
        if (result.rail) {
          rail = true;
          doc.body.classList.add('rail-panel');
          dismiss.title = 'Hide chat';
          dismiss.setAttribute('aria-label', dismiss.title);
          list.hidden = true;
          refresh();
          waitForTab();
        }
        if (!result.pinned) doc.body.prepend(h('small', null, 'Could not pin automatically. Use the window menu to keep above and on all workspaces.'));
      });
    }
    doc.head.append(h('style', null, `
      @font-face{font-family:Geist;src:url("fonts/Geist.woff2");font-weight:100 900;font-display:swap}
      @font-face{font-family:Arabic;src:url("fonts/NotoSansArabicUI-Regular.woff2");font-display:swap}
      @font-face{font-family:Arabic;src:url("fonts/NotoSansArabicUI-Bold.woff2");font-weight:700;font-display:swap}
      *{box-sizing:border-box;scrollbar-width:thin;scrollbar-color:#434347 transparent}
      [hidden]{display:none!important}
      body{margin:0;background:#101011;color:#f4f4f5;color-scheme:dark;font:14px/1.75 Geist,Arabic,sans-serif;
        display:flex;height:100vh;flex-direction:column;overflow:hidden}
      body.rail-panel{clip-path:inset(0 round 24px);border-radius:24px}
      header,footer,nav button{display:flex;align-items:center;gap:10px}
      header{padding:16px 14px 8px 19px;gap:8px}
      header b{font-size:11px}
      header b:empty{display:none}
      header div,nav span{min-width:0;flex:1}
      strong,small,nav span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      strong{font-size:14px;line-height:1.65}
      small{font-size:12px;color:#ababaf}
      i{width:32px;height:30px;flex:none;position:relative;transform:rotate(-10deg);
        background:radial-gradient(circle at 33% 15%,#ffffff96,transparent 55%),var(--face,#36cfaa);
        box-shadow:inset 0 -3px 5px #0003;border-radius:50%}
      i:before,i:after{content:"";position:absolute;top:12px;left:10px;width:4px;height:7px;
        border-radius:5px;background:ivory;box-shadow:0 1px 2px #0005}
      i:after{left:18px}
      i[data-shape="0"]{clip-path:polygon(50% 0,100% 36%,83% 98%,17% 98%,0 36%);border-radius:10px}
      i[data-shape="1"]{clip-path:polygon(50% 0,100% 95%,0 95%);border-radius:10px;transform:rotate(5deg)}
      i[data-shape="1"]:after,i[data-shape="1"]:before{top:16px}
      button,textarea{background:transparent;color:inherit;font:inherit;border:0}
      button{cursor:pointer;border-radius:50%;transition:background .15s,opacity .15s}
      button:hover,button[aria-pressed=true]{background:#303033}
      header button,footer button{width:32px;height:32px;flex:none;padding:0;font:21px/32px system-ui}
      header button{color:#c5c5ca}
      nav,section{overflow:auto;min-height:0}
      nav{flex:1;padding:8px}
      nav button{width:100%;padding:6px 10px;border-radius:12px;text-align:start}
      b{color:#75dbc3;font-size:12px;font-weight:500}
      b[data-alert=true]{color:#ffbf71}
      section{flex:1.6;padding:10px 18px 4px;scrollbar-color:#39393b transparent}
      p{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;margin:0 auto 11px 0;width:fit-content;
        max-width:90%;background:#232324;padding:11px 15px;border-radius:22px;line-height:1.78}
      p.mine{background:#29292b;margin-left:auto;margin-right:0}
      p.photos{width:90%}
      .gallery{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
      .gallery:not(:first-child){margin-top:9px}
      .gallery button{padding:0;border-radius:12px;overflow:hidden;background:#151517;cursor:zoom-in}
      .gallery button:only-child{grid-column:1/-1}
      .gallery img{display:block;width:100%;height:110px;object-fit:contain}
      .gallery button:only-child img{height:162px}
      .photo-view{position:fixed;inset:0;width:100%;height:100%;z-index:5;padding:10px;
        background:#101011fa;border-radius:0;cursor:zoom-out}
      .photo-view:hover{background:#101011fa}
      .photo-view img{width:100%;height:100%;object-fit:contain}
      .photo-view:after{content:"×";position:absolute;top:12px;right:12px;background:#222d;
        width:34px;line-height:34px;border-radius:50%;font-size:22px}
      section small{text-align:center;margin-top:16px}
      footer{margin:10px 13px 13px;padding:5px 6px 5px 14px;border-radius:23px;border:1px solid #39393c;
        background:#202022;align-items:flex-end;transition:border-color .15s}
      .questions{overflow:auto;min-height:0;flex:0 1 auto;max-height:78%;padding:8px 12px 12px}
      .questions .hidden{display:none}
      .q-card{background:#192522;border:1px solid #33514a;border-radius:16px;padding:12px;overflow-wrap:anywhere}
      .q-card+.q-card{margin-top:10px}
      .perm-title{display:flex;justify-content:space-between;color:#91e4c9;font-weight:600;font-size:12px}
      .q-block{margin:8px 0}
      .q-head,.q-hint,.q-card .qd,.q-card .q-num{color:#b1bfbc;font-size:12px;white-space:normal}
      .q-card .q-num{margin-inline-end:7px}
      .q-text{line-height:1.85;margin-bottom:8px}
      .q-card button,.q-other{border-radius:10px;padding:6px 10px;background:#25332f;color:inherit;font:inherit}
      .q-card button:hover,.q-card button.on{background:#34594e}
      .q-card .q-opt,.q-card .q-row,.q-other{display:block;width:100%;margin:5px 0;text-align:start;border:1px solid #40504c}
      .q-card .q-opt.on{border-color:#8de5cc}
      .q-card b,.q-card span{display:block;white-space:normal;color:inherit;font:inherit}
      .q-card .q-num{display:inline}
      .q-card .q-other{background:#121b19}
      .q-steps,.perm-actions{display:flex;gap:5px;flex-wrap:wrap;margin-top:9px;font-size:12px}
      .q-card .primary{background:#8de5cc;color:#13201d;font-weight:600}
      .q-card button:disabled{opacity:.5}
      footer:focus-within{border-color:#6dbbad}
      .bar,.files,.board-top{display:flex;align-items:center;gap:5px;padding:3px 14px}
      .bar{border-bottom:1px solid #26262b;padding-bottom:7px}
      .bar button,.files button,.board button{background:#252529;border-radius:10px;padding:4px 9px;font-size:12px}
      .bar button:hover,.board button:hover,.bar [aria-pressed=true]{background:#285049;color:#adffe4}
      .bar small{flex:1;text-align:end;font-variant-numeric:tabular-nums}
      .bar .stop{color:#ffaaa3}
      .files{flex-wrap:wrap;overflow:auto;max-height:92px}
      .files button{max-width:100%;overflow-wrap:anywhere}
      .files img{width:38px;height:32px;object-fit:cover;vertical-align:middle;border-radius:6px}
      .board{position:absolute;inset:0;background:#121215;z-index:3;overflow:auto;padding:12px}
      .board-top{padding:0 0 10px;position:sticky;top:0;background:#121215}
      .board-top strong{flex:1}
      .board .item{display:block;width:100%;margin-top:6px;padding:11px;text-align:start;font-size:14px}
      .board .item b{float:right;margin-left:6px}
      .board.overview{padding:0 14px 12px;background:#101012}
      .overview .board-top{padding:12px 2px 10px;background:#101012;z-index:1;gap:9px}
      .overview .board-top strong{font-size:15px;letter-spacing:-.25px}
      .overview .board-top button{height:30px;border-radius:16px;padding:0 11px;font-weight:500}
      .overview .board-top .new{background:#203934;color:#a1f4da}
      .overview .board-top .back{width:30px;padding:0;font-size:18px;color:#ccc}
      .overview .item{display:flex;align-items:center;gap:12px;margin:0 0 7px;
        background:#202024;border-radius:17px;padding:12px;min-height:94px}
      .overview .item:hover{background:#292a2e}
      .overview .item:focus-visible{outline:2px solid #8de5cc;outline-offset:-2px}
      .overview .item div{min-width:0;flex:1}
      .overview .item small{line-height:21px;color:#bcbcc5}
      .overview .item .line{display:flex;align-items:center;gap:8px;margin-bottom:3px}
      .overview .line strong{flex:1}
      .overview .line b{display:flex;align-items:center;gap:5px;font-size:11px;color:#a2a2ad}
      .overview .line b:before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
      .overview b[data-state="Working"],.overview b[data-state="Done"]{color:#81e9c2}
      .overview b[data-state="Attention"]{color:#ffc16f}
      .overview b[data-state="Error"]{color:#ff9393}
      .overview .item .detail{display:flex;gap:8px;margin-top:3px;color:#92929f;font-variant-numeric:tabular-nums}
      .overview time{flex:none}
      .overview time:empty{display:none}
      .overview .detail span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .board select{max-width:100%;padding:7px;background:#252529;color:inherit;border-radius:8px;margin:6px 0}
      .board pre,.gl{font:12px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere}
      .add{color:#99e7bd;background:#153024}.del{color:#ffa7a7;background:#351e25}.hunk,.meta{color:#80bbff}
      @media(prefers-reduced-motion:no-preference){
        body.reveal > *{animation:float-in .17s ease-out}
        body.leaving > *{animation:float-out .12s ease-in both}
        @keyframes float-in{from{opacity:.45;transform:translateX(var(--slide,12px))}}
        @keyframes float-out{to{opacity:.3}}
      }
      footer button{background:#8de5cc;color:#13201d;font-weight:600}
      footer button:hover{background:#acf9e5}
      footer button:disabled{background:#37373a;color:#909095;cursor:default}
      textarea{flex:1;min-width:0;resize:none;outline:none;line-height:24px;padding:4px 0;max-height:104px}
    `));
    var list = h('nav'), feed = h('section', { role: 'log' });
    var input = h('textarea', { rows: 1, dir: 'auto', placeholder: 'Message', 'aria-label': 'Message' });
    function fitInput() {
      input.style.height = 'auto';
      input.style.height = Math.max(32, input.scrollHeight) + 'px';
    }
    var send = h('button', { onclick: function () {
      if (!editable() || selected.ta.value !== input.value || selected.attachments.length !== shownFiles.length ||
          shownFiles.some(function (a, i) { return selected.attachments[i] !== a; })) return refresh();
      selected.submit();
      refresh();
    } }, '↑');
    var open = h('button', { title: 'Open in Workspace', 'aria-label': 'Open in Workspace', onclick: function () {
      if (S.tabs.includes(selected)) { window.focus(); activate(selected); }
    } }, '↗');
    var avatar = h('i'), heading = h('strong', { dir: 'auto' }), context = h('small', { dir: 'auto' });
    var status = h('b'), composer = h('footer', null, input, send);
    var dismiss = h('button', { title: 'Close Float', 'aria-label': 'Close Float',
      onclick: function () {
        if (!rail) return win.close();
        doc.body.classList.remove('reveal');
        doc.body.classList.add('leaving');
        clearTimeout(collapseTimer);
        collapseTimer = setTimeout(function () {
          if (!rail || win.closed) return cancelCollapse();
          api('POST', 'float-tabs', { marker: marker, action: 'collapse' }).then(function (result) {
            if (result.closed || result.pinned === false) cancelCollapse();
          }).catch(function (err) { cancelCollapse(); fail(err); });
        }, 135);
      } }, '×');
    var header = h('header', null, avatar, h('div', null, heading, context), status, open, dismiss);
    var hint = h('small', { hidden: true, style: 'padding:12px 16px;text-align:center' });
    var questions = h('div', { class: 'questions', hidden: true });
    var showQuestions = floatQuestions(questions, function () { return selected; }, refresh);
    var pinned = localStorage.getItem('sw-float-pin') === '1';
    var pin = h('button', { 'aria-pressed': String(pinned), title: 'Keep open when switching windows', onclick: function () {
      pinned = !pinned;
      pin.setAttribute('aria-pressed', String(pinned));
      localStorage.setItem('sw-float-pin', pinned ? '1' : '0');
    } }, 'Pin');
    var stop = h('button', { class: 'stop', onclick: function () {
      if (selected && selected.busy && selected.interrupt) selected.interrupt();
    } }, '■ Stop');
    var changes = h('button', { onclick: showChanges }, 'Diff');
    var stats = h('small');
    var bar = h('div', { class: 'bar' }, h('button', { title: 'All tabs · Ctrl+Alt+J', onclick: function () { showBoard(false); } }, 'Tabs'),
      h('button', { title: 'New chat', onclick: function () { showBoard(true); } }, '+'), pin, changes, stop, stats);
    var files = h('div', { class: 'files', hidden: true }), shownFiles = [];
    var board = h('div', { class: 'board', hidden: true }), overview = false, boardKey = '';
    var photoTab;
    function closePhoto() {
      photo.hidden = true;
      photo.replaceChildren();
      photoTab = null;
    }
    var photo = h('button', { class: 'photo-view', hidden: true, 'aria-label': 'Close image', onclick: closePhoto });
    photo.addEventListener('keydown', function (event) { if (event.key === 'Escape') closePhoto(); });
    function thumbnail(src) {
      var button = h('button', { title: 'View image', onclick: function () {
        photoTab = selected;
        photo.replaceChildren(h('img', { src: src, alt: 'Attachment' }));
        photo.hidden = false;
        photo.focus();
      } }, h('img', { src: src, alt: 'Attachment', onerror: function () {
        button.disabled = true;
        button.textContent = 'Image unavailable';
      } }));
      return button;
    }
    doc.body.append(header, bar, list, feed, questions, hint, files, composer, board, photo);

    function showChat() {
      overview = false; board.hidden = true;
      fitOverview(0);
      board.replaceChildren();
    }
    function boardTitle(title) {
      board.classList.remove('overview');
      fitOverview(0);
      board.hidden = false;
      board.replaceChildren(h('div', { class: 'board-top' }, h('strong', null, title),
        h('button', { onclick: showChat, title: 'Back' }, '×')));
    }
    function showChanges() {
      var change = selected && selected.floatChanges;
      if (!change) return;
      overview = false;
      boardTitle(change.cut ? 'Changes · partial' : 'Changes');
      board.append(h('pre', null, change.files.join('\n')));
      if (change.diff) board.append(diffEl(change.diff));
    }
    function faceColor(index) {
      return ['#ffc533','#40aaff','#37dbab','#f077ae','#a785ff','#ff9159'][index % 6];
    }
    function renderBoard() {
      var items = S.tabs.map(function (tab) {
        var info = floatDetails(tab, number(tab));
        return [number(tab), tab.info.spec.project, tab.info.title, floatingStatus(tab), floatTime(info), info.note, info.unread, info.face];
      });
      var key = JSON.stringify(items.map(function (item) { return item.slice(0, 4).concat(item.slice(5)); }));
      if (key === boardKey) {
        Array.prototype.forEach.call(board.querySelectorAll('.elapsed'), function (clock, index) {
          if (clock.textContent !== items[index][4]) clock.textContent = items[index][4];
        });
        return;
      }
      boardKey = key;
      var top = board.scrollTop;
      board.hidden = false;
      board.classList.add('overview');
      board.replaceChildren(h('div', { class: 'board-top' },
        h('strong', null, 'All tabs · ' + items.length),
        h('button', { class: 'new', onclick: function () { showBoard(true); } }, '+ New chat'),
        h('button', { class: 'back', title: 'Back', onclick: showChat }, '×')));
      if (!items.length) board.append(h('small', null, 'No open tabs'));
      items.forEach(function (item, index) {
        var tab = S.tabs[index];
        board.append(h('button', { class: 'item', onclick: function () {
          if (!S.tabs.includes(tab)) return;
          selected = tab; preview = ''; showChat(); refresh();
        } }, h('i', { 'data-shape': String((item[7] - 1) % 6), style: '--face:' + faceColor(item[7] - 1) }),
        h('div', null, h('div', { class: 'line' }, h('strong', { dir: 'auto' }, item[1] || item[2]),
          h('b', { 'data-state': item[3] }, item[3] + (item[6] ? ' · ' + item[6] : ''))),
        h('small', { dir: 'auto' }, item[1] ? item[2] : tab.info.spec.kind),
        h('small', { class: 'detail' }, h('time', { class: 'elapsed' }, item[4]), h('span', { dir: 'auto' }, item[5])))));
      });
      board.scrollTop = top;
      var last = board.lastChild;
      var content = last.offsetTop + last.offsetHeight + 14;
      var scale = win.devicePixelRatio || 1;
      fitOverview(Math.round(Math.min(540, content || 66 + items.length * 101) * scale));
    }
    function showBoard(create) {
      closePhoto();
      overview = !create;
      if (!create) { boardKey = ''; renderBoard(); return; }
      boardTitle('New chat');
      var picker = h('select', { 'aria-label': 'Project' }, h('option', { value: '' }, 'No project'),
        S.projects.map(function (p) { return h('option', { value: p.name }, p.name); }));
      picker.value = selected && selected.info.spec.project || '';
      var providers = h('div');
      function choices() {
        var p = S.projects.find(function (p) { return p.name === picker.value; });
        providers.replaceChildren();
        function add(label, agent) {
          var btn = h('button', { class: 'item', onclick: async function () {
            btn.disabled = true;
            var spec = { kind: 'chat', project: picker.value || undefined };
            if (agent === 'claude') spec.provider = agent;
            else spec.agent = agent;
            var tab = await openSession(spec, { background: true });
            btn.disabled = false;
            if (tab) { selected = tab; preview = ''; showChat(); refresh(); }
            else btn.textContent = label + ' · Retry';
          } }, label);
          providers.append(btn);
        }
        if (!S.web && (!p || p.localExists)) add('Codex · Computer', 'codex');
        if (!p || hasRemote(p)) { add('Codex · Server', 'codex-server'); add('Claude · Server', 'claude'); }
        if (!providers.children.length) providers.append('Open this project in Workspace to connect.');
      }
      picker.onchange = choices;
      board.append(picker, providers);
      choices();
    }
    floatOverview = function () { win.focus(); showBoard(false); };
    function shortcut(event) {
      if (event.ctrlKey && event.altKey && event.code === 'KeyJ') {
        event.preventDefault(); floatOverview();
      }
    }
    window.addEventListener('keydown', shortcut);
    win.addEventListener('keydown', shortcut);
    if (doc.addEventListener) doc.addEventListener('visibilitychange', function () {
      if (!doc.hidden) cancelCollapse();
    });
    win.addEventListener('focus', function () {
      cancelCollapse();
      if (!rail || !doc.body.style.setProperty) return;
      doc.body.style.setProperty('--slide', win.screenX < screen.availLeft + screen.availWidth / 2 ? '-18px' : '18px');
      doc.body.classList.remove('reveal');
      void doc.body.offsetWidth;
      doc.body.classList.add('reveal');
      refresh();
    });
    win.addEventListener('blur', function () {
      setTimeout(function () {
        if (rail && !pinned && !win.closed && !doc.hasFocus() && !doc.hidden) dismiss.click();
      }, 180);
    });
    input.addEventListener('paste', function (event) {
      if (editable() && selected.pasteFiles) selected.pasteFiles(event);
    });
    doc.body.addEventListener('dragover', function (e) { e.preventDefault(); });
    doc.body.addEventListener('drop', function (e) {
      e.preventDefault();
      if (editable() && board.hidden && questions.hidden && selected.addFiles) selected.addFiles(e.dataTransfer.files);
    });
    function attachments(tab) {
      var items = tab && tab.attachments || [];
      if (items.length === shownFiles.length && items.every(function (a, i) { return a === shownFiles[i]; })) return;
      shownFiles = items.slice();
      files.replaceChildren();
      items.forEach(function (a) {
        files.append(h('button', { title: 'Remove attachment', onclick: function () {
          var i = tab.attachments.indexOf(a);
          if (i >= 0) { tab.attachments.splice(i, 1); tab.renderAttach(); refresh(); }
        } }, a.name || h('img', { src: a.url, alt: 'Image' }), ' ×'));
      });
    }
    input.onkeydown = function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!send.disabled) send.click();
      }
    };
    function editable() {
      return S.tabs.includes(selected) && selected.msgs && selected.ta && selected.submit && !selected.watching &&
        !selected.trBusy && !selected.gone && !selected.ta.disabled;
    }
    input.oninput = function () {
      if (!editable()) return;
      fitInput();
      selected.ta.value = input.value;
      selected.ta.dispatchEvent(new Event('input', { bubbles: true }));
      send.disabled = !input.value.trim() && !shownFiles.length;
    };
    function refresh() {
      if (!S.tabs.includes(selected)) selected = S.tabs[0];
      if (selected && board.hidden && doc.hasFocus && doc.hasFocus()) selected.floatUnread = 0;
      if (overview) renderBoard();
      syncRail();
      var rows = S.tabs.map(function (t) {
        return [t.info.id, t.info.title, t.info.spec.project, floatingStatus(t), t === selected];
      });
      var key = JSON.stringify(rows);
      if (previous !== key) {
        previous = key;
        list.replaceChildren();
        if (!rows.length) list.append('No open tabs');
        rows.forEach(function (row, i) {
          var tab = S.tabs[i];
          list.append(h('button', { 'aria-pressed': String(row[4]), onclick: function () {
            selected = tab; preview = ''; refresh();
          } }, h('span', { dir: 'auto' }, row[1], h('small', null, row[2])),
          h('b', { 'data-alert': String(row[3] === 'Attention') }, row[3])));
        });
      }
      open.disabled = !selected;
      S.tabs.forEach(number);
      var details = selected && floatDetails(selected, number(selected));
      var shape = selected ? (details.face - 1) % 6 : 2;
      avatar.setAttribute('data-shape', String(shape));
      avatar.setAttribute('style', '--face:' + faceColor(shape));
      var project = selected && selected.info.spec.project;
      heading.textContent = selected ? project || selected.info.title || selected.info.spec.kind : 'No open tabs';
      context.textContent = project ? selected.info.title || '' : '';
      var state = selected && floatingStatus(selected);
      status.textContent = ['Working', 'Attention', 'Done', 'New', 'Error'].includes(state) ? state : '';
      status.setAttribute('data-alert', String(status.textContent === 'Attention'));
      var asking = showQuestions(selected);
      status.title = asking ? 'Question waiting' : '';
      composer.hidden = input.hidden = send.hidden = asking || !editable();
      hint.hidden = asking || !selected || !composer.hidden;
      if (!hint.hidden) hint.textContent = selected.attachments && selected.attachments.length ?
        'Review attachments in Workspace ↗' : 'Continue in Workspace ↗';
      var draft = input.hidden ? '' : selected.ta.value;
      if (input.value !== draft) { input.value = draft; fitInput(); }
      attachments(selected);
      files.hidden = composer.hidden || !shownFiles.length;
      send.disabled = !draft.trim() && !shownFiles.length;
      stop.hidden = !(selected && selected.busy && selected.interrupt);
      changes.hidden = !(selected && selected.floatChanges);
      stats.textContent = [details && floatTime(details), selected && selected.ctxEl && selected.ctxEl.textContent].filter(Boolean).join(' · ');
      stats.title = selected && selected.ctxEl && selected.ctxEl.title || '';
      send.title = selected && selected.busy ? 'Queue message' : 'Send message';
      send.setAttribute('aria-label', send.title);
      send.textContent = selected && selected.busy ? '↥' : '↑';
      if (photoTab && selected !== photoTab) closePhoto();
      feed.hidden = !(selected && selected.msgs);
      if (feed.hidden) { preview = ''; feed.replaceChildren(); return; }
      var messages = [];
      var children = selected.msgs.children;
      for (var i = children.length - 1; i >= 0 && messages.length < 12; i--) {
        var el = children[i], mine = el.classList.contains('umsg');
        if (!mine && !el.classList.contains('amsg')) continue;
        var text = floatMessage(el, mine);
        var thumbs = mine && el.querySelector('.uthumbs');
        var images = thumbs ? Array.from(thumbs.querySelectorAll('img'), function (img) {
          return img.getAttribute('src') || '';
        }).filter(function (src) { return /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(src); }) : [];
        if (thumbs && !images.length) text = [text, 'Image unavailable'].filter(Boolean).join('\n');
        if (text || images.length) messages.unshift([mine, text, images]);
      }
      // Keep image URLs out of the serialized refresh key.
      var lines = preview || [], keep = 0;
      while (keep < lines.length && keep < messages.length && lines[keep][0] === messages[keep][0] &&
             lines[keep][1] === messages[keep][1] && lines[keep][2].length === messages[keep][2].length &&
             lines[keep][2].every(function (src, j) { return src === messages[keep][2][j]; })) keep++;
      if (preview && keep === lines.length && keep === messages.length) return;
      var follow = !preview || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 32;
      preview = messages;
      while (feed.children.length > keep) feed.children[keep].remove();
      if (!messages.length) feed.append(h('small', null, 'No messages yet'));
      messages.slice(keep).forEach(function (m) {
        var bubble = h('p', { class: m[0] ? 'mine' : '', dir: 'auto' }, m[1] || null);
        if (m[2].length) {
          bubble.classList.add('photos');
          bubble.append(h('span', { class: 'gallery' }, m[2].map(thumbnail)));
        }
        feed.append(bubble);
      });
      if (follow) feed.scrollTop = feed.scrollHeight;
    }
    function closeFloat() { if (!win.closed) win.close(); }
    win.addEventListener('pagehide', function () {
      window.removeEventListener('pagehide', closeFloat);
      cancelCollapse();
      window.removeEventListener('keydown', shortcut);
      floatOverview = null;
      rail = false;
      win.clearInterval(timer);
      if (floatingWindow === win) floatingWindow = null;
    });
    window.addEventListener('pagehide', closeFloat, { once: true });
    refresh();
    var timer = win.setInterval(refresh, 750);
  }

  function wire() {
    if ((desktopFloat() || window.documentPictureInPicture) && $('#btn-tasks')) {
      $('#btn-tasks').parentNode.append(h('button', { class: 'rbtn', id: 'btn-float-tabs', title: 'Floating tabs',
        onclick: function () { floatTabs().catch(fail); } }, h('i', null, '▣'), h('span', null, 'Float')));
    }
    $('#btn-palette').addEventListener('click', openPalette);
    // closing the app window with work the other computers cannot see: the browser asks once
    if (!S.web) window.addEventListener('beforeunload', function (e) {
      if (S.leaving || !pendingWork().length) return;
      e.preventDefault(); e.returnValue = '';
    });
    $('#update-note').addEventListener('click', updateDialog);
    $('#usage').addEventListener('click', claudeUsageDialog);
    $('#server-stats').addEventListener('click', statsDialog);
    $('#btn-usage').addEventListener('click', usageDialog);
    $('#btn-history').addEventListener('click', function () { historyDialog(); });
    var bc = $('#btn-claude');
    if (bc) bc.addEventListener('click', function (e) { e.stopPropagation(); chatMenu(null, bc); });
    var bt = $('#btn-terminal');
    if (bt) bt.addEventListener('click', serverTerminal);
    var bf = $('#btn-files');
    if (bf) bf.addEventListener('click', serverFiles);
    var btk = $('#btn-tasks');
    if (btk) btk.addEventListener('click', function () { openTasks(); });
    $('#btn-settings').addEventListener('click', function (e) {
      menuAt(e.currentTarget, webItems([
        { label: 'Sessions · Claude & Codex — all projects…', k: runningTotal() ? runningTotal() + ' running' : '', action: function () { claudeSessionsDialog(null); } },
        { label: 'History…', action: function () { historyDialog(); } },
        { label: 'Check for updates', action: function () { checkUpdate(true); } },
        { label: 'Settings…', action: settingsDialog },
        { label: 'Health — everything at a glance…', action: healthDialog },
        S.web ? null : { label: 'Speed test — this computer ↔ server…', action: function () { if (window.SWComputers) window.SWComputers.speedTest(); } },
        { label: 'Saved prompts…', action: function () { if (window.SWPrompts) window.SWPrompts.dialog(); } },
        { label: 'Setup check…', action: function () { if (window.SWComputers) window.SWComputers.setupCheck(); } },
        { label: 'Computers — builds on your own computers…', action: function () { if (window.SWComputers) window.SWComputers.open(); } },
        { label: 'Grid: all tabs side by side', action: gridAll },
        { label: 'Single section', disabled: L.groups.length < 2, action: mergeAll },
        { label: 'Hide sidebar', k: 'Alt+M', action: toggleWorkMode },
        '-',
        S.web && !standalone() ? { label: 'Install as an app…', action: installApp } : null,
        S.web ? { label: 'Sign out', action: logout } : null,
        { label: 'Quit', action: quitApp }
      ]));
    });
    $('#btn-hide-side').addEventListener('click', function () { if (compact()) closeDrawer(); else setWorkMode(true); });
    if (COMPACT.addEventListener) COMPACT.addEventListener('change', applyCompact);
    $('#show-side').addEventListener('click', function () { setWorkMode(false); });
    if ($('#side-files-btn')) $('#side-files-btn').addEventListener('click', function () { var p = filesBtnProject(); if (p) openFiles(p); });
    $('#st-ssh').addEventListener('click', function () { refreshStatus(true); });
    $('#proj-filter').addEventListener('input', function (e) { S.filter = e.target.value; S.projectView = 'all'; renderProjects(); });
    // an extra window starts with the sidebar hidden: it is for the tabs
    var wk = localStorage.getItem(wkey('sw-work'));
    if (WID ? wk !== '0' : wk === '1') setWorkMode(true);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      refreshProjects();
      if (S.active && !String(window.getSelection ? window.getSelection() : '')) S.active.focus();     // a selection stays selected
    });
    // back to the window: what you can see now is seen
    window.addEventListener('focus', function () {
      L.groups.forEach(function (g) { if (g.active && g.active.isChat && !Object.keys(g.active.perms || {}).length) g.active.el.classList.remove('done'); });
    });
    var asked = false;
    document.addEventListener('click', function () {
      if (asked) return;
      asked = true;
      if (S.settings.bellNotify && window.Notification && Notification.permission === 'default') Notification.requestPermission();
    });
  }

  function startWindows(st) {
    S.booted = true;
    setInterval(syncTabs, 4000);
    window.addEventListener('focus', function () { syncTabs(); });
    if (WID) {
      setInterval(function () { api('POST', 'windows/' + WID).catch(function () {}); }, 20000);
      window.addEventListener('pagehide', function () {
        // closing (or reloading): the server gives the tabs back to the main window unless we return
        try {
          fetch('/api/windows/' + WID, { method: 'DELETE', keepalive: true, credentials: 'same-origin', headers: { 'X-Token': token, 'X-SW': '1' } });
        } catch (e) { /* closing anyway */ }
        tellWindows();
      });
    } else {
      // forget the saved layouts of extra windows that are gone
      var alive = (st.windows || []).map(function (w) { return w.id; });
      try {
        var drop = [];
        for (var i = 0; i < (localStorage.length || 0); i++) {
          var k = localStorage.key(i), m = /^sw-(layout|work):([a-z0-9]+)$/.exec(k || '');
          if (m && alive.indexOf(m[2]) < 0) drop.push(k);
        }
        drop.forEach(function (k) { localStorage.removeItem(k); });
      } catch (e) { /* storage not available */ }
    }
  }

  function boot() {
    if (!token) {
      fetch('/api/web-info', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }).then(function (info) {
        if (info.web) { S.web = true; start(); return; }
        document.body.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty-inner' },
          h('p', { class: 'empty-title' }, 'Open this window with: simabworkspace gui'))));
      });
      return;
    }
    start();
  }

  function start() {
    wire();
    // dictation: a mic beside every free-text field, in pages and dialogs (voice.js)
    if (window.SWTranslate) window.SWTranslate.load();
    if (window.SWVoice) S.voice = window.SWVoice.attachAll(document.body, { notify: function (m) { toast(m, 'warn'); } });
    var take = TAKE.length ? Promise.all(TAKE.map(function (sid) {
      return api('POST', 'sessions/' + sid + '/win', { win: WID }).catch(function () { return null; });
    })) : WID ? api('POST', 'windows/' + WID).catch(function () {}) : Promise.resolve();
    take.then(function () { return api('GET', 'state'); }).then(function (st) {
      S.web = !!st.web;
      document.body.classList.toggle('web', S.web);
      registerWorker();
      S.settings = st.settings;
      applyAppearance();
      S.server = st.server;
      S.projects = st.projects;
      S.projectsKey = JSON.stringify(st.projects);
      S.wsl = st.wsl;
      S.home = st.home || '';
      S.pc = st.pc || { on: false };
      S.defaultIgnores = st.defaultIgnores || [];
      S.lastTabs = WID ? [] : st.lastTabs;
      S.version = st.version;
      S.windows = st.windows || [];
      S.bootNow = st.now || 0;
      document.body.classList.toggle('extra-window', !!WID);
      renderProjects();
      var want = sessionStorage.getItem('sw-active');
      var mine = (st.sessions || []).filter(function (x) { return (x.win || '') === WID; });
      if (TAKE.length) want = TAKE[0];
      var fromNote = /[#&]open=([0-9a-f]{12})/.exec(location.hash);      // a tapped phone notification
      if (fromNote) want = fromNote[1];
      var placed = initLayout(mine.map(function (x) { return x.id; }));
      mine.forEach(function (info) { addTab(info, true, placed[info.id] || L.focused); });
      L.groups.slice().forEach(function (g) { if (!g.tabs.length && L.groups.length > 1) removeGroup(g); });
      L.groups.forEach(function (g) {
        var a = g.tabs.find(function (x) { return x.id === g.wantActive; }) || g.tabs[0];
        if (a) showInGroup(g, a);
      });
      syncOrder();
      renderLayout();
      applyCompact();
      var t = S.tabs.find(function (x) { return x.id === want; }) || (L.focused && L.focused.active) || S.tabs[0];
      if (t) activate(t); else renderEmpty();
      requestAnimationFrame(tearIn);
      refreshStatus(true);
      startWindows(st);
      // first run on a new machine: everything is set up in Settings
      if (!st.server.configured && !S.web) { toast('Welcome — set up this machine and your server here', 'ok', { timeout: 8000 }); settingsDialog(); }
      function visibleInterval(fn, ms) {
        setInterval(function () { if (!document.hidden) fn(); }, ms);
      }
      visibleInterval(refreshProjects, 5000);
      if (!S.web) {
        setTimeout(function () { checkUpdate(false); }, 3000);
        setInterval(function () { checkUpdate(false); }, 6 * 3600 * 1000);
      }
      refreshGit();
      visibleInterval(function () { refreshGit(); }, 10000);
      refreshRunning();
      setInterval(function () { refreshRunning(); }, 8000);
      visibleInterval(function () { refreshStatus(false); }, 20000);
      refreshDocker();
      visibleInterval(refreshDocker, 15000);
      if (!S.web) { refreshTunnels(); visibleInterval(refreshTunnels, 5000); }
      refreshUsage();
      visibleInterval(refreshUsage, 30000);
      refreshStats();
      setInterval(refreshStats, 5000);
      window.addEventListener('sw-usage', debounce(refreshUsage, 500));
    }).catch(function (e) {
      if (e.status === 401 && S.web) return;          // the sign-in page is shown
      document.body.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty-inner' },
        h('p', { class: 'empty-title' }, 'Cannot reach the app'), h('p', { class: 'muted' }, e.message + ' — run simabworkspace gui'))));
    });
  }

  var fonts = document.fonts && document.fonts.load
    ? Promise.all(['13px "Geist Mono"', 'bold 13px "Geist Mono"', '13px Geist', '13px "Noto Sans Arabic UI"'].map(function (f) { return document.fonts.load(f).catch(function () {}); }))
    : Promise.resolve();
  // start only after every <script> has run: while the page waits for a slow chat.js / files.js the answer to
  // /api/state can already come back, and its tabs then need window.SWChat / SWFiles
  function scriptsLoaded() {
    return document.readyState !== 'loading' ? Promise.resolve()
      : new Promise(function (res) { document.addEventListener('DOMContentLoaded', res, { once: true }); });
  }
  // a script whose download broke (shaky line, the WSL localhost link) fails silently: fetch it again
  var PARTS = [['SWChat', 'chat.js'], ['SWFiles', 'files.js']];     // used without a check (the rest are optional)
  function loadScript(src) {
    return new Promise(function (res) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = s.onerror = function () { res(); };
      document.body.appendChild(s);
    });
  }
  function missingParts(tries) {
    var miss = PARTS.filter(function (p) { return !window[p[0]]; });
    if (!miss.length) return Promise.resolve([]);
    if (tries <= 0) return Promise.resolve(miss.map(function (p) { return p[1]; }));
    return miss.reduce(function (pr, p) { return pr.then(function () { return loadScript(p[1] + '?r=' + Date.now()); }); }, Promise.resolve())
      .then(function () { return new Promise(function (r) { setTimeout(r, 400); }); })
      .then(function () { return missingParts(tries - 1); });
  }
  window.SW._missingParts = missingParts;
  Promise.all([fonts, scriptsLoaded()]).then(function () { return missingParts(4); }).then(function (miss) {
    if (!miss.length) return boot();
    document.body.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty-inner' },
      h('p', { class: 'empty-title' }, 'Could not load the app'), h('p', { class: 'muted' }, miss.join(', ') + ' did not load — reload the page'))));
  });
})();

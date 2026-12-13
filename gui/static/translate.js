// Translation providers (Settings → Translate): several OpenAI-style connections, one active.
// - English chat: a Persian prompt goes to Claude in English (chat.js submit)
// - Claude's questions and their options show in Persian when they are not (chat.js questionCard)
// - select a piece of an answer → Translate → Persian under each line
// - voice: the active provider's voice model instead of the browser's dictation (voice.js Cloud)
// The keys stay on the server; this file only sees whether one is set.
(function (root) {
  'use strict';
  var FA_RE = /[؀-ۿ]/;
  var cfg = { providers: [], active: '', english: false };
  var cache = {};

  function SW() { return root.SW; }
  function active() {
    for (var i = 0; i < cfg.providers.length; i++) if (cfg.providers[i].id === cfg.active) return cfg.providers[i];
    return null;
  }
  function ready() { var p = active(); return !!(p && p.model); }
  function voiceOn() { var p = active(); return !!(p && p.voiceModel); }
  function set(c) { if (c && Array.isArray(c.providers)) cfg = c; return cfg; }
  var loading = null;
  function load() { if (!saidLoad) loadSaid(); return (loading = SW().api('GET', 'translate').then(set).catch(function () { return cfg; })); }
  // the global "Chats in English" once the settings are here (a new chat's EN switch)
  function loaded() { return (loading || load()).then(function () { return !!cfg.english && ready(); }); }

  // texts → the same list in `to` (en | fa); with only, texts already in that language are kept
  function translate(texts, to, only) {
    var key = to + (only ? '1' : '0') + '\u0001' + texts.join('\u0002');
    if (cache[key]) return cache[key];
    var p = cache[key] = SW().api('POST', 'translate/text', { texts: texts, to: to, only: only ? 1 : 0 })
      .then(function (d) { return d.texts; });
    p.catch(function () { delete cache[key]; });
    return p;
  }
  // the Persian the user wrote for a translated prompt, kept on the server (every device shows it under the English)
  var said = {}, saidLoad = null;
  function loadSaid() {
    return (saidLoad = SW().api('GET', 'translate/said').then(function (d) {
      (d && d.said || []).forEach(function (x) { said[x[0]] = x[1]; });
      fillSaid(root.document);
    }).catch(function () { saidLoad = null; }));
  }
  function remember(en, fa) {
    if (!en || !fa) return;
    said[en] = fa;
    SW().api('POST', 'translate/said', { en: en, fa: fa }).catch(function () {});
  }
  function original(en) {
    if (!saidLoad && SW()) loadSaid();
    return Object.prototype.hasOwnProperty.call(said, en) ? said[en] : '';
  }
  // bubbles drawn before the list came: add the Persian now
  function fillSaid(el) {
    if (!el || !el.querySelectorAll) return;
    Array.prototype.forEach.call(el.querySelectorAll('.umsg'), function (m) {
      var b = m.querySelector('.ubody');
      if (!b || m.querySelector('.ufa')) return;
      var fa = said[b.textContent.trim()];
      if (!fa) return;
      var d = root.document.createElement('div');
      d.className = 'ufa'; d.dir = 'auto'; d.title = 'What you wrote'; d.textContent = fa;
      b.parentNode.insertBefore(d, b.nextSibling);
    });
  }

  function toEn(text) { return translate([text], 'en').then(function (t) { return t[0]; }); }

  // the text of every [dir=auto] element of a question card, shown in Persian (answers keep the original)
  function localize(el) {
    if (!ready()) return;
    var nodes = [];
    Array.prototype.forEach.call(el.querySelectorAll('[dir=auto]'), function (e) {
      Array.prototype.forEach.call(e.childNodes, function (n) {
        if (n.nodeType === 3 && n.nodeValue.trim() && !FA_RE.test(n.nodeValue)) nodes.push(n);
      });
    });
    if (!nodes.length) return;
    translate(nodes.map(function (n) { return n.nodeValue; }), 'fa', true).then(function (t) {
      nodes.forEach(function (n, i) {
        if (!t[i] || t[i] === n.nodeValue) return;
        if (n.parentNode && !n.parentNode.title) n.parentNode.title = n.nodeValue;
        n.nodeValue = t[i];
      });
    }).catch(function () {});
  }

  // select text in an answer → a small Translate button → Persian under each selected line
  var btn = null;
  function hideBtn() { if (btn) { btn.remove(); btn = null; } }
  function onSelect() {
    hideBtn();
    if (!ready()) return;
    var sel = root.getSelection && root.getSelection();
    var text = sel && sel.toString().trim();
    if (!text || !sel.rangeCount) return;
    var node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    var msg = node && node.closest && node.closest('.amsg, .umsg');
    if (!msg) return;
    var range = sel.getRangeAt(0), r = range.getBoundingClientRect();
    var h = SW().h;
    btn = h('button', { class: 'btn sm tr-pop', style: 'top:' + Math.max(4, r.top - 34) + 'px;left:' + Math.max(4, r.left) + 'px',
      onmousedown: function (e) { e.preventDefault(); },
      onclick: function () { hideBtn(); showUnder(msg, text, range); } }, 'Translate');
    document.body.append(btn);
  }
  // the paragraphs / list items / headings the selection touches (innermost only; code blocks stay as they are)
  var BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th';
  function pickBlocks(msg, range) {
    if (!range || !range.intersectsNode) return [];
    var all = Array.prototype.slice.call(msg.querySelectorAll(BLOCKS)).filter(function (b) {
      return range.intersectsNode(b) && !b.closest('pre, .tr-line') && blockText(b);
    });
    return all.filter(function (b) { return !all.some(function (o) { return o !== b && b.contains(o); }); });
  }
  function blockText(b) {
    return Array.prototype.map.call(b.childNodes, function (c) {
      return c.classList && c.classList.contains('tr-line') ? '' : c.textContent;
    }).join('').trim();
  }
  // a .tr-line with the Persian inside each block; hide: a click removes it (not inside buttons such as options)
  function addLines(blocks, hide) {
    var h = SW().h;
    var outs = blocks.map(function (b) {
      var o = h('div', { class: 'tr-line muted', dir: 'rtl' }, 'Translating…');
      if (hide) { o.title = 'Click to hide'; o.onclick = function () { o.remove(); }; }
      b.append(o);
      return o;
    });
    return translate(blocks.map(blockText), 'fa').then(function (t) {
      outs.forEach(function (o, i) { o.textContent = t[i] || ''; o.classList.remove('muted'); });
    }, function (e) { outs.forEach(function (o) { o.textContent = 'Translate failed: ' + e.message; }); });
  }
  function hasLine(b) {
    return Array.prototype.some.call(b.childNodes, function (c) { return c.classList && c.classList.contains('tr-line'); });
  }
  // a question card (Claude asks): the Persian under the question and each option, the English stays
  function translateCard(card) {
    var els = Array.prototype.filter.call(card.querySelectorAll('[dir=auto]'), function (e) {
      return e.tagName !== 'INPUT' && e.tagName !== 'TEXTAREA' && !hasLine(e) && blockText(e) && !FA_RE.test(blockText(e));
    });
    return els.length ? addLines(els, false) : Promise.resolve();
  }
  function showUnder(msg, text, range) {
    var h = SW().h;
    // the Persian right under each selected line, so the English and its translation sit together
    var picked = pickBlocks(msg, range);
    var blocks = picked.filter(function (b) { return !hasLine(b); });   // already translated: not again
    if (picked.length) {
      if (!blocks.length) return;
      addLines(blocks, true);
      return;
    }
    var lines = text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var box = h('div', { class: 'tr-box' }, h('div', { class: 'muted' }, 'Translating…'));
    msg.after(box);
    translate(lines, 'fa').then(function (t) {
      box.replaceChildren.apply(box, [h('button', { class: 'link tr-x', title: 'Close', onclick: function () { box.remove(); } }, '×')]
        .concat(lines.map(function (l, i) {
          return h('div', { class: 'tr-pair' }, h('div', { class: 'tr-src', dir: 'auto' }, l), h('div', { class: 'tr-fa', dir: 'rtl' }, t[i] || ''));
        })));
    }).catch(function (e) { box.replaceChildren(h('div', { class: 'muted' }, 'Translate failed: ' + e.message)); });
  }
  if (root.document) {
    document.addEventListener('mouseup', function () { setTimeout(onSelect, 0); });
    document.addEventListener('keyup', function (e) { if (e.shiftKey) setTimeout(onSelect, 0); });
    document.addEventListener('scroll', hideBtn, true);
  }

  // Settings → Translate
  function pane() {
    var h = SW().h, list = h('div', { class: 'tr-list' }), rows = [];
    var draft = JSON.parse(JSON.stringify(cfg));
    var eng = h('input', { type: 'checkbox' });
    eng.checked = !!draft.english;
    function inp(p, k, ph, type) {
      var i = h('input', { class: 'inp mono', placeholder: ph, type: type || 'text', 'data-voice-to-text': 'off' });
      i.value = p[k] || '';
      i.oninput = function () { p[k] = i.value; };
      return i;
    }
    function paint() {
      rows = draft.providers.map(function (p) {
        var radio = h('input', { type: 'radio', name: 'tr-active', title: 'Use this one' });
        radio.checked = draft.active === p.id;
        radio.onchange = function () { draft.active = p.id; };
        return h('div', { class: 'tr-prov' },
          h('div', { class: 'row' }, h('label', { class: 'check', style: 'flex:none' }, radio, h('span', null, 'Active')),
            inp(p, 'name', 'Name'), h('button', { class: 'btn sm danger', onclick: function () {
              draft.providers = draft.providers.filter(function (x) { return x !== p; });
              if (draft.active === p.id) draft.active = '';
              paint();
            } }, 'Remove')),
          h('div', { class: 'row' }, inp(p, 'baseUrl', 'Base URL (https://…/v1)'), inp(p, 'key', p.hasKey ? 'Key (set — empty keeps it)' : 'API key', 'password')),
          h('div', { class: 'row' }, inp(p, 'model', 'Chat model (translation)'), inp(p, 'voiceModel', 'Voice model (optional)')));
      });
      list.replaceChildren.apply(list, rows);
    }
    paint();
    var el = h('div', { class: 'tr-set' },
      h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:8px' },
        'The active connection translates your prompts to English, Claude’s questions to Persian and text you select. ' +
        'With a voice model, the mic uses it instead of this device’s dictation.'),
      h('label', { class: 'check' }, eng, h('span', null, 'Chats in English', h('small', null, 'New chats send your prompts in English (each chat has an EN switch).'))),
      list,
      h('button', { class: 'btn sm', onclick: function () {
        draft.providers.push({ id: Math.random().toString(16).slice(2, 10), name: '', baseUrl: '', key: '', model: '', voiceModel: '' });
        if (!draft.active) draft.active = draft.providers[0].id;
        paint();
      } }, '+ Add connection'));
    return { el: el, save: function () {
      draft.english = eng.checked;
      draft.providers = draft.providers.filter(function (p) { return (p.baseUrl || '').trim(); });
      return SW().api('POST', 'translate', draft).then(set).catch(SW().fail);
    } };
  }

  root.SWTranslate = { load: load, loaded: loaded, ready: ready, voiceOn: voiceOn, english: function () { return !!cfg.english && ready(); },
    hasFa: function (t) { return FA_RE.test(t); }, translate: translate, toEn: toEn, localize: localize, translateCard: translateCard, pane: pane,
    showUnder: showUnder, set: set, remember: remember, original: original };
})(typeof window !== 'undefined' ? window : this);

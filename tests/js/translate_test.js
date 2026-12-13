// The Persian behind an English prompt (gui/static/translate.js) under node:  node tests/js/translate_test.js
'use strict';
const path = require('path');
const assert = require('assert');
const { install } = require('./dom');

install();
const calls = [];
let server = [['fix it', 'درستش کن']];
global.window = global.window || global;
window.SW = { api: (m, p, b) => { calls.push([m, p, b]); return Promise.resolve(p === 'translate/said' ? { said: server } : { providers: [] }); } };
window.SW.h = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => { if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else e.setAttribute(k, v); });
  kids.forEach((k) => k != null && e.append(k)); return e;
};
const api0 = window.SW.api;
window.SW.api = (m, p, b) => p === 'translate/text' ? (calls.push([m, p, b]), Promise.resolve({ texts: b.texts.map((t) => 'فا:' + t) })) : api0(m, p, b);
require(path.resolve(__dirname, '..', '..', 'gui/static/translate.js'));
const TR = window.SWTranslate;

const tests = {
  async 'said: loaded from the server, bubbles drawn before it get the Persian, new ones are saved there'() {
    const m = document.createElement('div'); m.className = 'umsg';
    const b = document.createElement('div'); b.className = 'ubody'; b.textContent = 'fix it';
    m.append(b); document.body.append(m);
    assert.strictEqual(TR.original('fix it'), '', 'not here yet');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(TR.original('fix it'), 'درستش کن');
    assert.strictEqual(m.querySelector('.ufa').textContent, 'درستش کن', 'filled in after load');
    TR.load(); await new Promise((r) => setImmediate(r));
    assert.strictEqual(m.querySelectorAll('.ufa').length, 1, 'never twice');
    assert.strictEqual(calls.filter((c) => c[1] === 'translate/said' && c[0] === 'GET').length, 1, 'loaded once');
    TR.remember('hi', 'سلام');
    assert.strictEqual(TR.original('hi'), 'سلام');
    assert.deepStrictEqual(calls[calls.length - 1], ['POST', 'translate/said', { en: 'hi', fa: 'سلام' }]);
  },
  async 'select → Translate: the Persian goes right under each selected line, not in one box at the end'() {
    const m = document.createElement('div'); m.className = 'amsg';
    const mk = (tag, txt, parent) => { const e = document.createElement(tag); e.textContent = txt; (parent || m).append(e); return e; };
    const p1 = mk('p', 'I added Copy.'); const ul = mk('ul', ''); const li1 = mk('li', 'The button sits at the top.', ul);
    const li2 = mk('li', 'Nothing is saved.', ul); const p2 = mk('p', 'Not selected.');
    document.body.append(m);
    const range = { intersectsNode: (n) => n !== p2 && n !== li2 };
    TR.showUnder(m, 'whatever', range);
    const last = calls[calls.length - 1];
    assert.deepStrictEqual(last[2].texts, ['I added Copy.', 'The button sits at the top.'], 'ul itself is skipped: its items are inside');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(p1.querySelector('.tr-line').textContent, 'فا:I added Copy.');
    assert.strictEqual(li1.querySelector('.tr-line').textContent, 'فا:The button sits at the top.');
    assert.strictEqual(li2.querySelector('.tr-line'), null); assert.strictEqual(p2.querySelector('.tr-line'), null);
    assert.strictEqual(m.querySelector('.tr-box'), null, 'no box at the end');
    const n = calls.length;
    TR.showUnder(m, 'whatever', range);
    assert.strictEqual(calls.length, n, 'already translated lines are not asked again');
    assert.strictEqual(p1.querySelectorAll('.tr-line').length, 1);
    p1.querySelector('.tr-line').onclick();
    assert.strictEqual(p1.querySelector('.tr-line'), null, 'a click hides it');
  },
  async 'question card: the Persian under the question and each option, inputs and Persian text left alone'() {
    const card = document.createElement('div');
    const mk = (tag, txt) => { const e = document.createElement(tag); e.setAttribute('dir', 'auto'); e.textContent = txt; card.append(e); return e; };
    const q = mk('div', 'Which project?'); const o = mk('div', 'avahesab'); const fa = mk('div', 'سلام'); const inp = mk('input', '');
    document.body.append(card);
    await TR.translateCard(card);
    assert.strictEqual(q.querySelector('.tr-line').textContent, 'فا:Which project?');
    assert.strictEqual(o.querySelector('.tr-line').textContent, 'فا:avahesab');
    assert.strictEqual(fa.querySelector('.tr-line'), null); assert.strictEqual(inp.querySelector('.tr-line'), null);
    assert.ok(q.textContent.startsWith('Which project?'), 'the English stays');
    assert.strictEqual(q.querySelector('.tr-line').onclick, undefined, 'no click-to-hide inside options');
  }
};

(async () => {
let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
}
process.exit(failed ? 1 : 0);
})();

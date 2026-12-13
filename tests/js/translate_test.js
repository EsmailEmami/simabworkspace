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
  }
};

(async () => {
let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n     ')); }
}
process.exit(failed ? 1 : 0);
})();

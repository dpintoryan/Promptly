const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../inline.js'), 'utf8');

class Textarea extends EventTarget {
  value = 'before <x> after'; selectionStart = 7; selectionEnd = 10; selectionDirection = 'backward';
  get textLength() { return this.value.length; }
  matches(selector) { assert.equal(selector, ':disabled'); return !!this.disabled; }
  setSelectionRange(a,b,d) { this.selectionStart = a; this.selectionEnd = b; this.selectionDirection = d; }
  setRangeText(text,a,b) { this.value = this.value.slice(0,a) + text + this.value.slice(b); }
}
function setup() {
  const field = new Textarea();
  const document = new Proxy({activeElement: field}, {get(obj, key) {
    assert.equal(key, 'activeElement', 'must not inspect other page content'); return obj[key];
  }});
  const page = vm.createContext({document, HTMLTextAreaElement: Textarea, Event, AbortController});
  const env = {tab: 1, doc: 'doc1', deny: false, document, field};
  const chrome = {tabs: {query: async options => {
    assert.ok(options.active && options.currentWindow); return [{id:env.tab}];
  }}, scripting: {executeScript: async ({target, world, func, args}) => {
    assert.equal(target.tabId, env.tab); assert.equal(world, 'ISOLATED');
    assert.equal(target.allFrames, undefined);
    if (args[0] !== 'capture') assert.equal(target.documentIds.length, 1);
    if (env.deny || (target.documentIds && !target.documentIds.includes(env.doc))) throw Error('Cannot access');
    const result = vm.runInContext(`(${func})(...${JSON.stringify(args)})`, page);
    if (args[0] === 'capture' && !result.error) assert.deepEqual(Object.keys(result), ['text']);
    return [{documentId:env.doc, result}];
  }}};
  const popup = vm.createContext({chrome, crypto: require('node:crypto').webcrypto});
  vm.runInContext(source, popup);
  return Object.assign(env, {api:popup});
}
test('capture returns just selected text; apply and one-shot undo preserve surroundings and direction', async () => {
  const {field, api} = setup(); let inputs = 0; field.addEventListener('input', () => inputs++);
  assert.equal(await api.captureSelection(), '<x>');
  assert.equal(await api.applySelection('new\r\n🙂'), undefined);
  assert.equal(field.value, 'before new\n🙂 after');
  assert.equal(field.value.slice(field.selectionStart,field.selectionEnd), 'new\n🙂');
  assert.equal(await api.undoSelection(), undefined); assert.equal(field.value, 'before <x> after');
  assert.deepEqual([field.selectionStart, field.selectionEnd, field.selectionDirection], [7,10,'backward']);
  await assert.rejects(api.undoSelection(), /no replacement/i); assert.equal(inputs, 2);
});
const changes = {
  'different field': e => { e.document.activeElement = new Textarea(); },
  'selection moved': e => { e.field.selectionStart++; },
  'direction reversed': e => { e.field.selectionDirection = 'forward'; },
  'selected text modified': e => { e.field.value = e.field.value.replace(/<x>|ABC/, 'xyz'); },
  'field length changed': e => { e.field.value += '!'; },
  'input outside selection': e => { e.field.value = e.field.value.replace('before', 'BEFORE'); e.field.dispatchEvent(new Event('input')); },
  'new document': e => e.doc = 'doc2', 'different tab': e => e.tab++, 'restricted page': e => e.deny = true,
  'read-only field': e => e.field.readOnly = true, 'disabled field': e => e.field.disabled = true,
};
for (const op of ['apply','undo']) for (const [change, mutate] of Object.entries(changes)) {
  test(`${op} refuses ${change} without writing`, async () => {
    const e = setup(); await e.api.captureSelection(); if (op === 'undo') await e.api.applySelection('ABC');
    mutate(e); const before = e.field.value;
    await assert.rejects(op === 'apply' ? e.api.applySelection('new') : e.api.undoSelection(), /changed|select|allow/i);
    assert.equal(e.field.value, before);
    if (e.document.activeElement !== e.field) assert.equal(e.document.activeElement.value, 'before <x> after');
  });
}
test('failed recapture clears the previous selection; never reads a non-textarea value', async () => {
  const e = setup(); await e.api.captureSelection(); e.field.selectionEnd = e.field.selectionStart;
  await assert.rejects(e.api.captureSelection(), /select/i); await assert.rejects(e.api.applySelection('oops'), /capture/i);
  e.document.activeElement = {get value() { throw Error('must not access password'); }};
  await assert.rejects(e.api.captureSelection(), /textarea/i);
  e.deny = true; await assert.rejects(e.api.captureSelection(), /page/i);
});
test('manifest grants temporary page access and binds popup action', () => {
  const m = require('../manifest.json'); assert.equal(m.version, '3.0.0');
  assert.deepEqual(m.permissions.slice().sort(), ['activeTab','clipboardWrite','scripting','storage']);
  assert.deepEqual(m.host_permissions.slice().sort(), ['api.openai.com','api.anthropic.com','generativelanguage.googleapis.com','api.deepseek.com','api.x.ai'].map(h => `https://${h}/*`).sort());
  assert.equal(m.content_scripts, undefined); assert.equal(m.action.default_popup, 'popup.html');
  assert.ok(m.commands._execute_action.suggested_key.default);
});

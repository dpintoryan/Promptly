// Run: node --test tests/popup-smoke.cjs (jsdom must be resolvable, e.g. via NODE_PATH).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const turn = () => new Promise(resolve => setImmediate(resolve));
const draft = 'Please return <invoice_id> for {{client}}.\nKeep `a < b` and "due" under 80 words.';
const configured = { promptly_provider: 'openai', promptly_model: 'gpt-6-luna',
  promptly_api_keys: { openai: 'offline-test-only' } };

async function openPopup(t, seed = {}) {
  // outside-only + default resource policy: no subresource loads or inline scripts.
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'popup.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://popup.invalid/popup.html'
  });
  const w = dom.window, doc = w.document;
  t.after(() => w.close());
  const data = structuredClone(seed), writes = [], calls = [];
  w.chrome = { storage: { local: {
    async get(keys = null) {
      if (keys === null) return structuredClone(data);
      const result = typeof keys === 'object' && !Array.isArray(keys) ? { ...keys } : {};
      for (const k of typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys)) {
        if (Object.hasOwn(data, k)) result[k] = data[k];
      }
      return structuredClone(result);
    },
    async set(values) { writes.push(structuredClone(values)); Object.assign(data, structuredClone(values)); },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k]; }
  } } };
  w.fetch = (url, options) => new Promise((resolve, reject) => {
    const { signal } = options;
    calls.push({ url, options, finish: text => resolve({ ok: true, json: async () => ({
      choices: [{ finish_reason: 'stop', message: { content: text } }]
    }) }) });
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const id = name => {
    const node = doc.getElementById(name);
    assert.ok(node, `popup.html must contain #${name}`);
    return node;
  };
  for (const name of ['draft', 'suggestion', 'improve', 'demo', 'cancel']) id(name);
  for (const script of doc.querySelectorAll('script[src]')) {
    const src = script.getAttribute('src');
    assert.match(src, /^[\w.-]+\.js$/, 'load only packaged scripts');
    vm.runInContext(fs.readFileSync(path.join(root, src), 'utf8'), dom.getInternalVMContext(), {filename: src});
  }
  // Let DOMContentLoaded, async storage reads and their continuation handlers finish.
  await turn();
  function type(value) { id('draft').value = value; id('draft').dispatchEvent(new w.Event('input', {bubbles:true})); }
  function shortcut() { id('draft').dispatchEvent(new w.KeyboardEvent('keydown', {
    key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true
  })); }
  return { doc, id, data, writes, calls, type, shortcut, window: w };
}

test('demo works without a key, makes no request and leaves the draft untouched', async t => {
  const p = await openPopup(t);
  p.type(draft);
  const visibility = () => [...p.doc.querySelectorAll('[hidden]')];
  const before = visibility();
  p.id('demo').click(); await turn();
  assert.notDeepEqual(visibility(), before, 'demo should reveal the bundled example');
  assert.equal(p.id('draft').value, draft);
  p.id('demo').click(); await turn();
  assert.deepEqual(visibility(), before, 'second click hides the example');
  assert.equal(p.calls.length, 0);
});

test('shortcut and repeated submits share one request; saved history opt-out prevents writes', async t => {
  const p = await openPopup(t, {...configured, promptly_remember:false});
  assert.equal(p.id('remember').checked,false);
  p.type(draft); await turn(); assert.equal(p.calls.length, 0, 'typing is local');
  p.shortcut(); p.shortcut(); await turn();
  assert.equal(p.calls.length, 1, 'Ctrl+Enter starts a request, even when pressed twice');
  p.id('improve').click(); p.shortcut(); await turn();
  assert.equal(p.calls.length, 1, 'neither entry point duplicates the pending request');
  const req = p.calls[0];
  const body = JSON.parse(req.options.body);
  assert.equal(body.messages.find(m => m.role === 'user')?.content, draft);
  assert.equal(body.model, configured.promptly_model);
  assert.equal(req.options.headers.Authorization, 'Bearer offline-test-only');
  const edit = draft.replace('Please return', 'Return');
  req.finish(edit); await turn();
  assert.equal(p.id('suggestion').value, edit);
  assert.equal(p.id('draft').value, draft);
  assert.deepEqual(p.data.promptly_history ?? [], []);
  // Catch content written temporarily and then cleared, including renamed storage keys.
  for (const write of p.writes) assert.ok(!JSON.stringify(write).includes('<invoice_id>'), 'stored draft/preview');
});

test('lost placeholder is rejected without changing the draft', async t => {
  const p = await openPopup(t, configured);
  p.type(draft); p.id('improve').click(); await turn();
  assert.equal(p.calls.length, 1);
  p.calls[0].finish(draft.replace('<invoice_id>', 'invoice')); await turn();
  assert.equal(p.id('suggestion').value, '');
  assert.equal(p.id('draft').value, draft);
  assert.equal(p.id('improve').disabled, false);
});

test('cancel aborts the pending request, preserves the draft and permits an explicit retry', async t => {
  const p = await openPopup(t, configured);
  p.type(draft); p.id('improve').click(); await turn();
  assert.equal(p.calls.length, 1);
  p.id('cancel').click(); await turn();
  assert.equal(p.calls[0].options.signal.aborted, true);
  assert.equal(p.id('draft').value, draft);
  assert.equal(p.id('suggestion').value, '');
  assert.equal(p.calls.length, 1, 'no automatic retry');
  p.id('improve').click(); await turn();
  assert.equal(p.calls.length, 2);
  p.calls[1].finish(draft); await turn();
  assert.equal(p.id('suggestion').value, draft);
});

test('upgrade keeps old favorite and key; history-off and key removal are independent', async t => {
  const entry = {id:'old',rawPrompt:'<i>original</i>',optimizedPrompt:'<i>original</i>',favourite:true};
  const p = await openPopup(t,{...configured,promptly_remember:false,promptly_history:[entry,{...entry,id:'ordinary',favourite:false}]});
  p.id('history').open=true; p.id('history').dispatchEvent(new p.window.Event('toggle')); await turn();
  assert.equal(p.id('entries').querySelector('i'),null);
  p.id('entries').querySelector('button').click(); assert.equal(p.id('suggestion').value,entry.optimizedPrompt);
  p.window.confirm = () => true; p.id('remove').click(); await turn();
  assert.equal(p.data.promptly_history.length,2); assert.deepEqual(p.data.promptly_api_keys,{});
  p.id('history').open=true;
  p.id('clearHistory').click(); await turn(); assert.deepEqual(p.data.promptly_history,[entry]);
  const button = label => [...p.id('entries').querySelectorAll('button')].find(b => b.textContent === label);
  assert.equal(button('Delete'),undefined);
  button('Unfavorite').click(); await turn(); assert.equal(p.data.promptly_history[0].favourite,false);
  button('Delete').click(); await turn(); assert.deepEqual(p.data.promptly_history,[]);
});
test('review shows a local diff; Keep and Use are distinct and history saves by default', async t => {
  const p = await openPopup(t,configured);
  assert.equal(p.id('remember').checked,true);
  const original='Please summarize.', edit='Summarize.';
  p.type(original); p.id('improve').click(); p.calls[0].finish(edit); await turn();
  assert.ok(p.id('changes').querySelector('del')); assert.equal(p.data.promptly_history[0].optimizedPrompt,edit);
  p.id('keep').click(); assert.equal(p.id('draft').value,original);
  p.id('improve').click(); p.calls[1].finish(edit); await turn();
  p.id('use').click(); assert.equal(p.id('draft').value,edit);
});

test('saved retired Sonnet is replaced in the picker, disclosure and first rewrite without re-saving', async t => {
  const p = await openPopup(t,{promptly_provider:'anthropic',promptly_model:'claude-sonnet-4-5',promptly_models:{anthropic:'claude-sonnet-4-5'},promptly_api_keys:{anthropic:'test-only'}});
  assert.equal(p.id('model').value,'claude-sonnet-5-5');
  assert.match(p.id('disclosure').textContent,/claude-sonnet-5-5/);
  assert.ok(!Array.from(p.id('models').options).some(o=>o.value==='claude-sonnet-4-5'));
  p.type(draft);p.id('improve').click();await turn();
  assert.equal(JSON.parse(p.calls[0].options.body).model,'claude-sonnet-5-5');
  p.id('cancel').click();await turn();
});

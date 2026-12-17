const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const mac = path.join(root, 'macos');
const turn = () => new Promise(resolve => setImmediate(resolve));
// Same grounded report as desktop-review.test.js (that file registers unit tests on import).
const draft = 'Make a summary of the report. Under 80 words.';
const report = {
  text: 'Summarize the report. Under 80 words.',
  missingContext: ['Which report should be summarized?'], ambiguity: [], constraints: ['Under 80 words.'],
  techniques: [{id: 'clarity', before: 'Make a summary of', after: 'Summarize', why: 'Use a direct instruction.'}],
};

async function openEditor(t, {key = true, response = report, original = draft, host = 'mac'} = {}) {
  const dir = host === 'windows' ? path.join(root, 'windows') : mac;
  const dom = new JSDOM(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), {
    runScripts: 'outside-only', url: 'https://editor.invalid/index.html',
  });
  const w = dom.window, doc = w.document, messages = [], prohibited = [];
  t.after(() => { w.close(); assert.deepEqual(prohibited, [], 'unexpected browser API or WK operation'); });
  function deny(name) { return () => { prohibited.push(name); throw new Error(`Unexpected ${name}`); }; }
  w.fetch = deny('browser fetch');
  w.XMLHttpRequest.prototype.send = deny('XHR');
  w.navigator.clipboard = {read: deny('clipboard.read'), readText: deny('clipboard.readText')};
  w.getSelection = doc.getSelection = deny('page selection');
  async function handle(message) {
    switch (message.op) {
      case 'readPreferences': return {promptly_provider: 'openai'};
      case 'keyGet': return key ? {openai: 'test-only'} : {};
      case 'fetch': return {status: 200, data: {choices: [{finish_reason: 'stop', message: {content: JSON.stringify(response)}}]}};
      case 'writePreferences': assert.equal(message.values.promptly_history[0].rawPrompt,original); return true;
      case 'source': case 'returnWithCopy': return true;
      default: return deny(message.op)();
    }
  }
  if (host === 'windows') {
    const listeners = [];
    w.chrome = {webview: {
      addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
      postMessage(message) {
        messages.push(message);
        void (async () => {
          await turn();
          try {
            const value = await handle(message);
            for (const fn of listeners) fn({data: {reply: message.reply, ok: true, value}});
          } catch (err) {
            for (const fn of listeners) fn({data: {reply: message.reply, ok: false, error: err.message}});
          }
        })();
      },
    }};
  } else {
    w.webkit = {messageHandlers: {promptly: {postMessage: async message => {
      messages.push(message);
      await turn(); // WKScriptMessageHandlerWithReply replies asynchronously.
      return handle(message);
    }}}};
  }
  const id = name => { const n = doc.getElementById(name); assert.ok(n, `missing #${name}`); return n; };
  for (const script of doc.querySelectorAll('script[src]')) {
    const name = script.getAttribute('src');
    assert.match(name, /^[\w.-]+\.js$/, 'load only bundled scripts');
    const file = [dir, mac, root].map(folder => path.join(folder, name)).find(candidate => fs.existsSync(candidate));
    assert.ok(file, `missing script ${name}`);
    vm.runInContext(fs.readFileSync(file, 'utf8'), dom.getInternalVMContext(), {filename: file});
  }
  async function until(predicate, description) {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
      assert.ok(Date.now() < deadline, `Timed out: ${description} (status: ${id('status').textContent})`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await turn();
  }
  function input(name, text) {
    id(name).value = text;
    id(name).dispatchEvent(new w.Event('input', {bubbles: true}));
  }
  const actions = () => messages.filter(m => !['readPreferences', 'keyGet','writePreferences'].includes(m.op));
  await until(() => !id('improve').disabled, 'editor initialization');
  w.dispatchEvent(new w.Event('focus')); w.dispatchEvent(new w.Event('pageshow'));
  await turn();
  assert.deepEqual(actions(), [], 'opening or focusing the editor must stay local');
  assert.equal(id('draft').value, '');
  for (const name of ['demo', 'example', 'tryExample']) assert.equal(doc.getElementById(name), null);
  assert.ok(!doc.body.textContent.includes('Promptly does not read your screen or clipboard on open.'));
  assert.equal(w.promptlyDesktop.pasteKeys, host === 'windows' ? 'Ctrl+V' : '⌘V');
  if (host === 'windows') assert.doesNotMatch(doc.body.textContent, /Keychain|⌘/);
  else assert.match(doc.body.textContent, /Keychain/);
  return {doc, id, until, input, actions, host};
}

function revealReport(p) {
  const button = p.id('explain');
  assert.equal(button.getAttribute('aria-expanded'),'false');
  assert.equal(p.id('explanation').hidden,true);
  assert.equal(p.id('suggestion').closest('[hidden]'),null);
  assert.equal(p.id('returnCopy').closest('[hidden]'),null);
  button.click(); assert.equal(button.getAttribute('aria-expanded'),'true');
}
function checkCategories(p) {
  const analysis = p.id('analysis');
  assert.equal(analysis.closest('[hidden]'), null);
  for (const category of [/missing\s+context/i, /ambigui/i, /constraint/i, /technique/i]) {
    assert.match(analysis.textContent, category);
  }
  return analysis.textContent;
}

async function improve(p) {
  p.input('draft', draft); await turn();
  assert.deepEqual(p.actions(), [], 'typing alone must not trigger a native action');
  p.id('improve').click();
  await p.until(() => p.actions().some(m => m.op === 'fetch') && !p.id('improve').disabled, 'one completed Improve request');
  assert.deepEqual(p.actions().map(m => m.op), ['fetch']);
  if (p.actions()[0].reply) assert.notEqual(p.actions()[0].id, p.actions()[0].reply, 'cancel id must survive the Windows reply id');
  const {messages} = JSON.parse(p.actions()[0].body);
  assert.equal(messages.find(m => m.role === 'user')?.content, draft);
  return messages;
}

for (const host of ['mac', 'windows']) {

test(`${host}: Improve reviews one JSON response, and return with copy uses the user edit`, async t => {
  const p = await openEditor(t, {host});
  const messages = await improve(p);
  assert.match(messages.find(m => m.role === 'system')?.content, /JSON/i);
  assert.equal(p.id('suggestion').value, report.text);
  assert.equal(p.id('draft').value, draft);
  revealReport(p);
  p.id('explain').click(); revealReport(p);
  for (const [exclude, expected] of [['ins', draft], ['del', report.text]]) {
    const diff = p.id('changes').cloneNode(true);
    diff.querySelectorAll(exclude).forEach(n => n.remove());
    assert.equal(diff.textContent, expected, `diff without ${exclude} must reconstruct the text`);
  }
  const analysis = checkCategories(p);
  for (const s of [...report.missingContext, ...report.constraints, report.techniques[0].why]) assert.ok(analysis.includes(s), s);
  const buttons = [...p.doc.querySelectorAll('button')].filter(b => !b.closest('[hidden]') &&
    (b.hasAttribute('data-source') || /source|reference/i.test([b.textContent, b.title, b.getAttribute('aria-label')].join(' '))));
  assert.ok(buttons.length, 'a source button is available');
  for (const button of buttons) {
    const start = p.actions().length;
    button.click();
    await p.until(() => p.actions().length > start, 'explicit source request');
    const sent = p.actions().slice(start);
    assert.deepEqual(sent.map(m => m.op), ['source']);
    assert.ok(button.dataset.source === sent[0].id && ['clarity', 'structure', 'example','instructionStudy'].includes(sent[0].id));
  }
  const edited = 'Summarize this report. Under 80 words.';
  p.input('suggestion', edited); await turn();
  assert.match(p.id('analysis').textContent, /\b(edited|changed)\b/i);
  assert.ok(!p.id('analysis').textContent.includes(report.techniques[0].why), 'clear stale rationale');
  assert.deepEqual(p.actions().map(m => m.op), ['fetch', ...buttons.map(() => 'source')]);
  p.id('returnCopy').click();
  await p.until(() => p.actions().some(m => m.op === 'returnWithCopy'), 'explicit return with copy');
  assert.deepEqual(p.actions().map(m => m.op), ['fetch', ...buttons.map(() => 'source'), 'returnWithCopy']);
  assert.equal(p.actions().at(-1).text, edited);
  assert.equal(p.id('draft').value, draft);
  assert.match(p.id('status').textContent, host === 'windows' ? /Ctrl\+V/ : /⌘V/);
});

test(`${host}: Improve rejects a JSON review that cites a constraint absent from the draft`, async t => {
  const p = await openEditor(t, {host, response: {...report, constraints: ['Must rhyme.']}}); await improve(p);
  assert.equal(p.id('draft').value, draft);
  assert.equal(p.id('suggestion').value, '');
  assert.ok(p.id('review').hidden);
});

test(`${host}: an inexact technique quote never hides the cat rewrite or triggers another request`, async t => {
  const original = 'Make me a fancy, cute cat wearing a top hat. It has to be superrrr cute.';
  const text = 'Depict an exceptionally cute, fancy cat wearing a top hat, for example with a playful head tilt.';
  const p = await openEditor(t,{host,original,response:{text,missingContext:[],ambiguity:[],constraints:['wearing a top hat'],techniques:[{id:'visual',before:'super cute',after:'playful head tilt',why:'Unverified rationale.'}]}});
  p.input('draft',original); p.id('improve').click();
  await p.until(()=>!p.id('improve').disabled,'completed rewrite');
  assert.equal(p.id('suggestion').value,text); assert.equal(p.id('draft').value,original);
  revealReport(p);
  assert.match(p.id('analysis').textContent,/No technique explanation could be verified/);
  assert.doesNotMatch(p.id('analysis').textContent,/Unverified rationale|identical/);
  assert.ok(p.id('changes').querySelector('ins'));
  assert.deepEqual(p.actions().map(m=>m.op),['fetch']);
});

}

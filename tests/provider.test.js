const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../providers.js'), 'utf8');
const text = '  a\nb  ';
const fixtures = {
  openai: (reason, usage) => ({choices:[{finish_reason:reason, message:{content:text}}], usage:usage && {prompt_tokens:3, completion_tokens:0}}),
  anthropic: (reason, usage) => ({stop_reason:reason, content:[{type:'text',text:'  a\n'},{type:'text',text:'b  '}], usage:usage && {input_tokens:3,output_tokens:0}}),
  gemini: (reason, usage) => ({candidates:[{finishReason:reason,content:{parts:[{text:'hidden',thought:true},{text:'  a\n'},{text:'b  '}]}}], usageMetadata:usage && {promptTokenCount:3,candidatesTokenCount:0}}),
};
function client(fetch, extra = {}) {
  const api = vm.createContext({fetch, AbortController, DOMException, setTimeout, clearTimeout, ...extra});
  vm.runInContext(source, api);
  return (id, signal) => api.callProvider(id, 'fake', 'model', 'system', 'draft', 128, signal);
}
for (const id of ['openai','grok','deepseek','anthropic','gemini']) {
  const fixture = fixtures[id] || fixtures.openai;
  const [done, cut] = id === 'gemini' ? ['STOP','MAX_TOKENS'] : id === 'anthropic' ? ['end_turn','max_tokens'] : ['stop','length'];
  test(`${id}: whole text, reported or absent usage, no incomplete output`, async () => {
    let data, calls = 0;
    const run = client(async (_url, options) => {
      ++calls;
      assert.equal(options.method,'POST');
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(options.body.includes('draft') && options.body.includes('system'));
      return {ok:true,json:async () => data};
    });
    for (const usage of [true,false]) {
      data = fixture(done, usage);
      assert.deepEqual({...await run(id)}, {text,inputTokens:usage ? 3 : null,outputTokens:usage ? 0 : null});
    }
    for (const [reason, err] of [[cut,{name:"TruncationError"}],[undefined,/complete/],['BLOCKED',/complete/]]) {
      data = fixture(reason, false);
      await assert.rejects(run(id), err);
    }
    assert.equal(calls,5);
  });
}
test('abort before dispatch, during body read, and internal timeout', async () => {
  const controller = new AbortController();
  controller.abort();
  let sent = 0;
  await assert.rejects(client(() => { sent++; })('openai',controller.signal), {name:'AbortError'});
  assert.equal(sent,0);
  for (const timeout of [true,false]) {
    const c = new AbortController();
    let expire, cleared = false;
    const run = client(async (_, {signal}) => ({ok:true,json:() => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      if (timeout) expire(); else c.abort();
    })}), {setTimeout: (fn, ms) => {assert.equal(ms,60000); expire = fn; return 42;}, clearTimeout: id => {assert.equal(id,42); cleared = true;}});
    await assert.rejects(run('gemini', c.signal), {name:timeout ? 'TimeoutError' : 'AbortError'});
    assert.ok(cleared);
  }
});
test('malformed, empty, and mixed content are never successful', async () => {
  for (const [id,data] of [['openai',{choices:[{finish_reason:'stop',message:{content:' '}}]}],['anthropic',{stop_reason:'end_turn',content:[{type:'text',text:'partial'},{type:'tool_use'}]}],['gemini',{candidates:[{finishReason:'STOP',content:{parts:[{text:'partial'},{}]}}]}]]) {
    await assert.rejects(client(async () => ({ok:true,json:async () => data}))(id));
  }
});

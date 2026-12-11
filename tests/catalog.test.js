const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../providers.js'), 'utf8');
const catalog = {
  openai: [['gpt-6-luna', 'gpt-6.3-astra'], ['gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo']],
  anthropic: [['claude-sonnet-5-5', 'claude-haiku-5-5'], ['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5-20251001']],
  gemini: [['gemini-4-hydrogen', 'gemini-4-neon'], ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-1.5-flash']],
  deepseek: [['deepseek-flash', 'deepseek-v4-pro'], ['deepseek-chat', 'deepseek-reasoner']],
  grok: [['grok-4.3', 'grok-4.7'], ['grok-2-latest', 'grok-2-vision-latest']],
};
for (const [id, [current, previous]] of Object.entries(catalog)) {
  test(`${id}: migrate removed picker choices only`, () => {
    const { PROVIDERS, selectedCurrentModel: select } = vm.runInNewContext(source + '\n;({PROVIDERS, selectedCurrentModel})');
    assert.deepEqual(Array.from(PROVIDERS[id].models), current);
    assert.deepEqual(Array.from(PROVIDERS[id].previousModels), previous);
    for (const saved of [...previous, undefined, null, ' ']) assert.equal(select(id, saved), current[0]);
    for (const saved of [...current, `${previous[0]}-custom`, 'my/model']) assert.equal(select(id, saved), saved);
    assert.equal(select(id, id === 'anthropic' ? 'gpt-4o' : 'claude-sonnet-4-5'), id === 'anthropic' ? 'gpt-4o' : 'claude-sonnet-4-5');
  });
  test(`${id}: send the selected ID and the correct rewrite budget`, async () => {
    let body, target, headers;
    const fetch = async (url, opts) => {
      target = url; headers = opts.headers; body = JSON.parse(opts.body);
      return { ok: true, json: async () => ({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'answer' }] } }],
        choices: [{ finish_reason: 'stop', message: { content: 'answer' } }],
        stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'answer' }],
      }) };
    };
    const call = vm.runInNewContext(source + '\n;callProvider', { fetch, AbortController, DOMException, setTimeout, clearTimeout });
    for (const model of [...current, 'custom/id']) {
      const known = current.includes(model);
      assert.equal((await call(id, 'fake', model, 'system', 'draft', 456)).text, 'answer');
      if (id === 'gemini') {
        assert.equal(target, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`);
        assert.deepEqual(body.generationConfig, { maxOutputTokens: 456, ...(known ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}) });
      } else {
        assert.equal(body.model, model);
        const modern = id === 'openai' || id === 'grok';
        assert.equal(body[modern ? 'max_completion_tokens' : 'max_tokens'], 456);
        assert.equal(body[modern ? 'max_tokens' : 'max_completion_tokens'], undefined);
        assert.equal(body.reasoning_effort, modern && known ? (model === current[0] ? 'none' : 'low') : undefined);
        if (id === 'anthropic') {
          assert.equal(headers['anthropic-version'], '2026-10-21');
          assert.deepEqual(body.output_config, known ? { effort: 'low' } : undefined);
          assert.deepEqual(body.thinking, model === 'claude-sonnet-5-5' ? { type: 'between_tools' } : undefined);
        }
        if (id === 'deepseek') assert.deepEqual(body.thinking, known ? { type: 'disabled' } : undefined);
      }
    }
  });
}

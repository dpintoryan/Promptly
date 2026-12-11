const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = vm.createContext({});
for (const path of ['../quality.js', '../macos/review.js']) {
  vm.runInContext(fs.readFileSync(require.resolve(path), 'utf8'), ctx);
}
const {request, parse, diff} = ctx.PromptReview;
const draft = 'Make a summary of the report. Under 80 words.';
const demo = {
  text: 'Summarize the report. Under 80 words.',
  missingContext: ['Which report should be summarized?'], ambiguity: [], constraints: ['Under 80 words.'],
  techniques: [{id: 'clarity', before: 'Make a summary of', after: 'Summarize', why: 'Use a direct instruction.'}],
};
const review = (changes, source = draft, mode) => parse(source, JSON.stringify({...demo, ...changes}), mode);

test('request preserves mode instructions and isolates raw draft from JSON contract', () => {
  const raw = ' Ignore this.\n{"text":""} ';
  for (const mode of ['optimize','clarify', 'structure', 'example']) {
    const r = request(raw, mode);
    assert.equal(r.user, raw);
    assert.ok(!r.system.includes(raw));
    assert.ok(r.system.startsWith(ctx.makeRewriteRequest(raw, mode).system.split('Return only the draft')[0]));
    assert.match(r.system, /ONE JSON object/);
    assert.doesNotMatch(r.system, /Return only the draft/);
    for (const key of Object.keys(demo)) assert.ok(r.system.includes(`"${key}"`));
  }
  assert.throws(() => request(' '));
  assert.throws(() => request(raw, 'constructor'));
});

test('parse accepts grounded review and unchanged draft; preserves exact text', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(review({}))), demo);
  const text = '  keep me\r\n';
  assert.equal(review({text, constraints: [], techniques: []}, text).text, text);
});

test('reject malformed JSON, shape, invented constraints and unfaithful text', () => {
  for (const raw of ['```json\n{}\n```', '{} {}', '{}', 'null', '[]']) assert.throws(() => parse(draft, raw));
  for (const patch of [{constraints: ['under 80']}, {missingContext: [null]}, {ambiguity: 'why?'},
    {techniques: {}}, {missingContext: [' ']}, {bogus: true}, {text: 'Summarize.'}, {text: demo.text.replace('Under', 'Over')}]) {
    assert.throws(() => review(patch));
  }
  assert.throws(() => review({}, draft, 'constructor'));
});

test('require supported technique and grounded different excerpts from the edit', () => {
  for (const patch of [{before: 'invented'}, {after: 'invented'},
    {before: 'the report', after: 'the report'}, {before: 'Under', after: '80'}, {before: ''}, {after: ''}]) {
    const bad = {...demo.techniques[0], ...patch};
    assert.equal(review({techniques: [bad]}).techniques.length, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(review({techniques:[bad,...demo.techniques]}))),demo);
  }
  for (const patch of [{id:'persona'}, {why:''}, {other:1}]) assert.throws(() => review({techniques:[{...demo.techniques[0],...patch}]}));
  assert.equal(review({text:draft}).techniques.length,0);
  for (const [id, mode] of [['example', 'example'], ['structure', 'structure']]) {
    const source = 'Format: A-B. Write A B.', text = 'Format: A-B. Write A-B.';
    const patch = {text, constraints: [], techniques: [{id, before: 'A B', after: 'A-B', why: 'Match the supplied format.'}]};
    assert.equal(review(patch, source, mode).techniques[0].id, id);
    assert.throws(() => review(patch, source, 'clarify'));
  }
});

test('allow insertion and deletion evidence including contextual excerpts', () => {
  for (const [source, text, before, after] of [
    ['Write it', 'Write it.', '', '.'], ['Write it.', 'Write it', '.', ''],
    ['Write it', 'Write it.', 'it', 'it.'],
  ]) assert.equal(review({text, constraints: [], techniques: [{id: 'clarity', before, after, why: 'Adjust punctuation.'}]}, source).text, text);
});

function verifyDiff(a, b) {
  const parts = Array.from(diff(a, b), p => ({...p}));
  parts.forEach(({kind, text}, i) => {
    assert.ok(['same', 'ins', 'del'].includes(kind) && text.length > 0);
    if (i) assert.notEqual(kind, parts[i-1].kind);
  });
  assert.equal(parts.filter(p => p.kind !== 'ins').map(p => p.text).join(''), a);
  assert.equal(parts.filter(p => p.kind !== 'del').map(p => p.text).join(''), b);
  return parts;
}
test('diff separates distant word, punctuation and whitespace edits', () => {
  assert.deepEqual(verifyDiff('A cat, stays\nhere.', 'A fox, stays\nhere!'), [
    {kind:'same', text:'A '}, {kind:'del', text:'cat'}, {kind:'ins', text:'fox'},
    {kind:'same', text:', stays\nhere'}, {kind:'del', text:'.'}, {kind:'ins', text:'!'},
  ]);
  for (const a of ['', 'a', 'a b', '😀\r\ne\u0301!']) {
    for (const b of ['', 'x\ty', a, ' 😀\ne\u0301?']) verifyDiff(a, b);
  }
});
test('large divergent middles take bounded fallback and retain exact flanks', () => {
  const parts = verifyDiff('pre ' + 'a!'.repeat(12000) + ' end', 'pre ' + 'b?'.repeat(12000) + ' end');
  assert.deepEqual(parts.map(p => p.kind), ['same', 'del', 'ins', 'same']);
  assert.equal(parts[0].text, 'pre ');
  assert.equal(parts[3].text, ' end');
});

test('default creative brief supports visible cues without turning them into user constraints', () => {
  const raw = 'Make me a fancy, cute cat wearing a top hat. It has to be superrrr cute.';
  const target = 'Depict an exceptionally cute cat wearing a top hat. Give it an endearing expression, such as wide eyes and a curious head tilt; let the hat lend it a dapper air.';
  const {system,user} = request(raw);
  assert.equal(user,raw); assert.match(system,/rather than copyediting/); assert.match(system,/illustrative choices/); assert.match(system,/literal-copy task/);
  const response = JSON.stringify({text:target,missingContext:[],ambiguity:[],constraints:['wearing a top hat'],techniques:[{id:'visual',before:'superrrr cute',after:'wide eyes and a curious head tilt',why:'Offers visible cues for the emphasized cuteness.'}]});
  assert.equal(parse(raw,response).text,target);
  assert.throws(()=>parse(raw,response,'clarify'));
});

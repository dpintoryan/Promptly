const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');

function storage(seed) {
  const data = structuredClone(seed);
  const local = {
    get: async defaults => structuredClone({...defaults, ...data}),
    set: async values => Object.assign(data, structuredClone(values)),
  };
  const ctx = vm.createContext({window:{}, chrome:{storage:{local}}, crypto:{randomUUID}});
  vm.runInContext(readFileSync(require.resolve('../storage.js'), 'utf8'), ctx);
  return {data, ...vm.runInContext('({addHistoryEntry, setHistoryFavorite, deleteHistoryEntry, clearNonfavoriteHistory})', ctx)};
}

test('retention keeps all favorites and the newest ten other entries in order', async () => {
  const favorites = Array.from({length:13}, (_, i) => ({id:`star-${i}`, favourite:true}));
  const s = storage({promptly_history:favorites});
  for (let i=0; i<12; i++) await s.addHistoryEntry({rawPrompt:String(i)});
  const entries = s.data.promptly_history;
  assert.deepEqual(entries.filter(e => e.favourite), favorites);
  assert.deepEqual(entries.filter(e => !e.favourite).map(e => e.rawPrompt), ['11','10','9','8','7','6','5','4','3','2']);
});

test('storage protects a favorite from individual and bulk deletion until explicitly unstarred', async () => {
  const favorite = {id:'star', favourite:true};
  const s = storage({promptly_history:[{id:'ordinary'}, favorite]});
  await s.deleteHistoryEntry('star');
  assert.deepEqual(s.data.promptly_history, [{id:'ordinary'}, favorite]);
  await s.clearNonfavoriteHistory();
  assert.deepEqual(s.data.promptly_history, [favorite]);
  await s.setHistoryFavorite('star', false);
  assert.deepEqual(s.data.promptly_history, [{id:'star', favourite:false}]);
  await s.deleteHistoryEntry('star');
  assert.deepEqual(s.data.promptly_history, []);
});

test('storage refuses a new history entry after opt-out', async () => {
  const s = storage({promptly_remember:false});
  await s.addHistoryEntry({rawPrompt:'private'});
  assert.equal(s.data.promptly_history, undefined);
});

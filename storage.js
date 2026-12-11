// Keep v2 key names and history entry shapes so an in-place reload needs no migration.
const STORE = window.promptlyDesktop?.storage ?? chrome.storage.local;
const historyKey = 'promptly_history';
async function readSettings() {
  return STORE.get({promptly_provider: 'openai', promptly_model: '', promptly_api_keys: {},
    promptly_models: {}, promptly_remember: true, promptly_inline: false});
}
async function getHistory() { return (await STORE.get({[historyKey]: []}))[historyKey]; }
const {addHistoryEntry, setHistoryFavorite, deleteHistoryEntry, clearNonfavoriteHistory} = (() => {
  let pending = Promise.resolve();
  function update(change) {
    const run = async () => {
      const entries = await change(await getHistory());
      if (!entries) return;
      let nonfavorites = 0;
      await STORE.set({[historyKey]: entries.filter(e => e.favourite || ++nonfavorites <= 10)});
    };
    // Serialize read-modify-write, including across extension windows when available.
    if (!window.promptlyDesktop && window.navigator?.locks) return window.navigator.locks.request(historyKey, run);
    const next = pending.then(run);
    pending = next.catch(() => {});
    return next;
  }
  return {
    addHistoryEntry: entry => update(async entries => {
      if (!(await STORE.get({promptly_remember: true})).promptly_remember) return;
      return [{...entry, id: crypto.randomUUID(), createdAt: new Date().toISOString(), favourite: false}, ...entries];
    }),
    setHistoryFavorite: (id, favourite) => update(entries => entries.map(e => e.id === id ? {...e, favourite} : e)),
    deleteHistoryEntry: id => update(entries => entries.filter(e => e.id !== id || e.favourite)),
    clearNonfavoriteHistory: () => update(entries => entries.filter(e => e.favourite)),
  };
})();

'use strict';
const el = id => document.getElementById(id);
const desktop = window.promptlyDesktop;
const draft = el('draft'), suggestion = el('suggestion');
let settings, request, activeReport, captured = false;
function status(text) { el('status').textContent = text; }
function handle(id, event, fn) {
  if (!el(id)) return; // Some controls exist only on one platform.
  el(id).addEventListener(event, async e => { try { await fn(e); } catch (err) { status(err.message); } });
}
function dropReview() { activeReport = null; el('review').hidden = true; suggestion.value = ''; el('changes').replaceChildren(); }
function dropTarget() { captured = false; if (!desktop) el('undo').hidden = true; el('use').textContent = 'Use edit'; }
// Resolve legacy picker IDs consistently for display, disclosure and dispatch.
function modelFor(id) {
  return selectedCurrentModel(id, settings.promptly_models[id] || (id === settings.promptly_provider && settings.promptly_model));
}
function displayProviderForm() {
  const id = el('provider').value, provider = PROVIDERS[id];
  el('model').value = modelFor(id);
  el('models').replaceChildren(...provider.models.map(model => new Option(model, model)));
  el('key').value = settings.promptly_api_keys[id] || '';
}
function sync() {
  el('provider').value = settings.promptly_provider;
  displayProviderForm();
  el('remember').checked = settings.promptly_remember;
  if (!desktop) {
    el('inline').checked = settings.promptly_inline;
    el('capture').hidden = !settings.promptly_inline;
  }
  if (!settings.promptly_inline) dropTarget();
  const id = settings.promptly_provider;
  el('disclosure').textContent = settings.promptly_api_keys[id]
    ? `Improve sends this draft to ${PROVIDERS[id].name} (${modelFor(id)}). Your provider may charge for the request.`
    : 'To edit a live draft, save a provider and API key first. The demo works offline.';
}
async function update(values) { await STORE.set(values); Object.assign(settings, values); sync(); }
function busy(on) {
  for (const id of ['config','improve','capture','mode','clearHistory','undo']) if (el(id)) el(id).disabled = on;
  draft.readOnly = on; el('cancel').hidden = !on; el('cancel').disabled = false;
}
// Mark the changed span, retaining shared prefix and suffix; linear even for long drafts.
function showChanges() {
  const a = draft.value, b = suggestion.value, out = el('changes');
  if (desktop) { if (el('explanation').hidden) return; renderDesktopReview(a,b,activeReport,out,el('analysis')); return; }
  if (a === b) { out.textContent = 'Unchanged.'; return; }
  let i = 0, j = 0;
  while (i < Math.min(a.length,b.length) && a[i] === b[i]) i++;
  while (j < Math.min(a.length,b.length)-i && a[a.length-1-j] === b[b.length-1-j]) j++;
  const del = document.createElement('del'), ins = document.createElement('ins');
  del.textContent = a.slice(i,a.length-j); ins.textContent = b.slice(i,b.length-j);
  out.replaceChildren(a.slice(0,i),del,ins,b.slice(b.length-j));
}
function setExplanation(open) {
  el('explanation').hidden = !open;
  el('explain').setAttribute('aria-expanded', String(open));
  el('explain').textContent = open ? 'Hide explanation' : 'Explain changes';
  if (open) showChanges();
}
handle('explain','click',() => setExplanation(el('explanation').hidden));
function preview(text, report = null) {
  activeReport = report; suggestion.value = text; el('review').hidden = false;
  if (desktop) setExplanation(false); else showChanges();
}
async function improve() {
  if (request || !settings) return;
  const provider = settings.promptly_provider, model = modelFor(provider);
  const key = settings.promptly_api_keys[provider];
  if (!key) { el('settings').open = true; el('key').focus(); status('Save a provider key to request an edit.'); return; }
  const original = draft.value, mode = el('mode').value;
  const {system, user} = desktop ? PromptReview.request(original,mode) : makeRewriteRequest(original,mode);
  request = new AbortController(); busy(true); dropReview(); status('Requesting one edit…');
  try {
    const result = await callProvider(provider,key,model,system,user,4096,request.signal);
    const report = desktop ? PromptReview.parse(original,result.text,mode) : null;
    const text = report ? report.text : checkSuggestion(original,result.text);
    preview(text,report);
    status(text === original ? 'Keep as written. The provider returned the original.' : 'Review the edit before using it.');
    if (settings.promptly_remember) {
      try { await addHistoryEntry({provider,model,framework:mode,rawPrompt:original,optimizedPrompt:text,...(report ? {report} : {}),inputTokens:result.inputTokens,outputTokens:result.outputTokens}); }
      catch { status('Review is ready, but history could not be saved.'); }
    }
  } catch (err) { status(err.name === 'AbortError' ? 'Cancelled. Your draft is unchanged.' : err.message); }
  finally { request = null; busy(false); }
}
function previewValue() { return checkSuggestion(draft.value,suggestion.value); }
handle('improve','click',improve);
handle('draft','keydown',e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); return improve(); } });
handle('cancel','click',() => { request?.abort(); el('cancel').disabled = true; });
handle('draft','input',() => { dropReview(); dropTarget(); status(''); });
handle('mode','change',dropReview);
handle('suggestion','input',showChanges);
handle('keep','click',() => { dropReview(); status('Original kept.'); draft.focus(); });
handle('returnCopy','click',async () => { await desktop.returnWithCopy(previewValue()); status('Copied. Press ⌘V in your app to paste.'); });
handle('copy','click',async () => { const text = previewValue(); if (desktop) await desktop.copy(text); else await navigator.clipboard.writeText(text); status('Copied suggestion.'); });
handle('use','click',async () => {
  const text = previewValue();
  if (captured) { await applySelection(text); captured = false; el('undo').hidden = false; el('use').textContent = 'Use edit'; }
  draft.value = text; dropReview(); status('Edit applied.');
});
handle('capture','click',async () => {
  if (request || !settings.promptly_inline) return;
  dropTarget(); const text = await captureSelection();
  if (request || !settings.promptly_inline) return;
  draft.value = text; dropReview(); captured = true; el('use').textContent = 'Apply to selection'; status('Selection captured locally. Review before sending.');
});
handle('undo','click',async () => { await undoSelection(); dropTarget(); dropReview(); status('Original selection restored on page.'); });
handle('demo','click',() => {
  const demo = el('example'); demo.hidden = !demo.hidden;
  el('demo').setAttribute('aria-expanded', String(!demo.hidden)); el('demo').textContent = demo.hidden ? 'Show offline demo' : 'Hide offline demo';
});
handle('provider','change',displayProviderForm);
handle('tryExample','click',() => {
  if (request || (draft.value && !confirm('Replace this draft with the bundled example?'))) return;
  dropTarget(); draft.value = el('demoDraft').textContent;
  const report = sampleReview(draft.value,el('demoEdit').textContent); preview(report.text,report);
  status('Offline sample. Review the edit or try Keep original.');
  suggestion.focus();
});
handle('save','click',async () => {
  const id = el('provider').value, model = el('model').value.trim(), key = el('key').value.trim();
  if (!model || !key) throw new Error('Enter a model ID and key before saving.');
  await update({promptly_provider:id,promptly_model:model,promptly_models:{...settings.promptly_models,[id]:model},promptly_api_keys:{...settings.promptly_api_keys,[id]:key}});
  status('Provider saved locally. No test request was sent.'); el('settings').open = false;
});
handle('remove','click',async () => {
  const id = el('provider').value;
  if (!confirm(`Remove the saved ${PROVIDERS[id].name} key from this profile?`)) return;
  const keys = {...settings.promptly_api_keys}; delete keys[id]; await update({promptly_api_keys:keys}); status('Saved key removed.');
});
for (const [id,key] of [['inline','promptly_inline'],['remember','promptly_remember']]) {
  handle(id,'change',async () => { try { await update({[key]:el(id).checked}); } catch (err) { sync(); throw err; } });
}
async function renderHistory() {
  const entries = await getHistory(), list = el('entries'); list.replaceChildren();
  if (!entries.length) { list.textContent = 'No saved rewrites.'; return; }
  for (const entry of entries) {
    const row = document.createElement('section');
    function button(label, fn) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = async () => { if (!request) { try { await fn(); } catch (err) { status(err.message); } } }; row.append(b);
    }
    const title = document.createElement('p'); title.textContent = entry.rawPrompt; row.append(title);
    button('Review saved edit',() => { dropTarget(); draft.value = entry.rawPrompt; preview(entry.optimizedPrompt,entry.report); status('Reviewing saved edit.'); el('history').open = false; });
    button(entry.favourite ? 'Unfavorite' : 'Favorite',async () => { await setHistoryFavorite(entry.id,!entry.favourite); await renderHistory(); });
    if (!entry.favourite) button('Delete',async () => { if (confirm('Delete this history entry?')) { await deleteHistoryEntry(entry.id); await renderHistory(); } });
    list.append(row);
  }
}
handle('history','toggle',() => { if (el('history').open) return renderHistory(); });
handle('clearHistory','click',async () => { if (confirm('Delete all nonfavorite history entries? Favorites will be kept.')) { await clearNonfavoriteHistory(); await renderHistory(); } });
async function init() {
  el('config').disabled = true;
  settings = await readSettings();
  if (!Object.hasOwn(PROVIDERS,settings.promptly_provider)) { settings.promptly_provider = 'openai'; settings.promptly_model = ''; }
  for (const provider of Object.values(PROVIDERS)) el('provider').add(new Option(provider.name,provider.id));
  sync(); busy(false);
}
init().catch(() => status('Could not read settings. Reopen Promptly to retry.'));

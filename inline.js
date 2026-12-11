// Classic popup script. Only this self-contained function runs in the tab,
// in this extension's isolated world in the main frame.
function editTextarea(operation, token, suggestion) {
  const key = '__promptlyInlineSelection';
  const stale = {error: 'The field or selection changed. Select the text again, or use Copy.'};
  const field = document.activeElement;
  let state = globalThis[key];
  if (operation === 'capture') {
    state?.controller.abort();
    delete globalThis[key];
  }
  if (!(field instanceof HTMLTextAreaElement) || field.matches(':disabled') || field.readOnly) {
    return {error: 'Select text in an editable textarea first.'};
  }
  // Fingerprint only the active textarea inside the isolated page world. No
  // unselected text is retained, returned to the popup, or sent to a provider.
  function fingerprint(value) {
    let a = 2166136261, b = 5381;
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619); b = Math.imul(b, 33) ^ c;
    }
    return `${a}:${b}`;
  }
  const start = field.selectionStart;
  const end = field.selectionEnd;
  if (operation === 'capture') {
    if (start === end) return {error: 'Select the text you want to rewrite first.'};
    const original = field.value.slice(start, end);
    state = {token, field, start, end, direction: field.selectionDirection, original,
      stamp: fingerprint(field.value), expected: original, phase: 'apply', dirty: false, controller: new AbortController()};
    globalThis[key] = state;
    field.addEventListener('input', event => {
      if (event !== state.ownEvent) state.dirty = true;
    }, {capture: true, signal: state.controller.signal});
    return {text: original};
  }
  if (!state || state.token !== token || state.phase !== operation || state.dirty ||
      state.field !== field || state.stamp !== fingerprint(field.value) || state.start !== start || state.end !== end ||
      state.direction !== field.selectionDirection || field.value.slice(start, end) !== state.expected) return stale;

  const undo = operation === 'undo';
  const replacement = undo ? state.original : suggestion.replace(/\r\n?/g, '\n');
  field.setRangeText(replacement, start, end, 'select');
  field.setSelectionRange(start, start + replacement.length, state.direction);
  state.end = start + replacement.length;
  state.stamp = fingerprint(field.value);
  state.expected = replacement;
  state.phase = 'undo';
  if (undo) {
    state.controller.abort();
    delete globalThis[key];
  }
  // Notify controlled forms. Ignore only our event, not nested site edits.
  state.ownEvent = new Event('input', {bubbles: true, composed: true});
  field.dispatchEvent(state.ownEvent);
  delete state.ownEvent;
  return {ok: true};
}

let inlineTarget;
let inlineBusy = false;
async function runInline(operation, suggestion) {
  if (inlineBusy) throw new Error('Another selection operation is in progress.');
  inlineBusy = true;
  try {
    if (operation === 'capture') inlineTarget = undefined;
    else if (inlineTarget?.phase !== operation) throw new Error(operation === 'undo' ? 'There is no replacement to undo.' : 'Capture a selection first.');
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    if (tab?.id == null || (inlineTarget && tab.id !== inlineTarget.tabId)) throw new Error('The active tab changed. Select the text again.');
    const token = inlineTarget?.token ?? crypto.randomUUID();
    const target = {tabId: tab.id};
    if (inlineTarget) target.documentIds = [inlineTarget.documentId];
    let entry;
    try {
      [entry] = await chrome.scripting.executeScript({target, world: 'ISOLATED', func: editTextarea, args: [operation, token, suggestion ?? null]});
    } catch {
      throw new Error('The page changed or does not allow inline editing. Use Copy instead.');
    }
    const result = entry?.result;
    if (result?.error) throw new Error(result.error);
    if (operation === 'capture' && typeof result?.text === 'string' && entry.documentId) {
      inlineTarget = {tabId: tab.id, documentId: entry.documentId, token, phase: 'apply'};
      return result.text;
    }
    if (!result?.ok) throw new Error('Inline editing is unavailable on this page. Use Copy instead.');
    if (operation === 'apply') inlineTarget.phase = 'undo';
    else inlineTarget = undefined;
  } finally {
    inlineBusy = false;
  }
}

function captureSelection() { return runInline('capture'); }
async function applySelection(suggestion) {
  if (typeof suggestion !== 'string') throw new Error('The suggestion must be text.');
  await runInline('apply', suggestion);
}
function undoSelection() { return runInline('undo'); }

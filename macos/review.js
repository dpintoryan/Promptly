'use strict';
// Classic script; load quality.js first. All offsets refer to the original strings.
globalThis.PromptReview = (() => {
  const methods = { optimize: ['clarity', 'structure', 'visual'], clarify: ['clarity'], structure: ['clarity', 'structure'], example: ['clarity', 'example'] };
  function request(draft, mode = 'optimize') {
    const base = makeRewriteRequest(draft, mode);
    const format = [
      'Return ONE JSON object only, without fences or commentary. Use exactly these fields:',
      '{"text":"edited draft","missingContext":[],"ambiguity":[],"constraints":[],"techniques":[]}',
      'Use text for the faithful edit or unchanged draft. Each missingContext or ambiguity item is a brief question or observation about the supplied draft: name the missing input or competing interpretations and why the answer would differ. Do not answer it, prescribe a requirement, or guess a fact.',
      'Each constraints item is a nonempty exact excerpt of an explicit constraint in the original draft. Never infer constraints. Use empty arrays when there is nothing to report.',
      `Allowed technique ids for this mode: ${methods[mode].join(', ')}. Clarity means clarifying instructions; structure means grouping existing instructions or given constraints; example means using a supplied example only. Visual means translating a requested aesthetic into illustrative visible cues; label those cues as choices, not user requirements. Use no other methods.`,
      'Each technique has exactly {"id":"...","before":"...","after":"...","why":"..."}. Cite different, exact, contiguous excerpts of a real change from the draft and text respectively. Use an empty string only on the absent side of an insertion or deletion. Explain why the specific change makes the requested deliverable, relevant context, or existing constraint easier to follow; do not promise better performance. Explain each substantive improvement. For a changed prompt include at least one technique; for unchanged text return techniques: [].',
    ].join('\n');
    // The shared helper ends with a plain-text output instruction. Replace only that contract.
    return { system: base.system.replace('Return only the draft, without commentary or extra delimiters.', format), user: base.user };
  }

  function diff(original, edited) {
    if (typeof original !== 'string' || typeof edited !== 'string') throw new TypeError('Diff needs two strings.');
    if (original === edited) return original ? [{kind: 'same', text: original}] : [];
    const tokenize = text => text.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\s]/gu) || [];
    const a = tokenize(original), b = tokenize(edited), out = [];
    function add(kind, text) {
      if (!text) return;
      const prev = out[out.length - 1];
      if (prev && prev.kind === kind) prev.text += text;
      else out.push({kind, text});
    }
    let i = 0, j = 0, endA = a.length, endB = b.length;
    while (i < endA && i < endB && a[i] === b[i]) i++;
    add('same', a.slice(0, i).join(''));
    j = i;
    while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
    // A longest-common-subsequence table keeps separated changes local. Bound its
    // quadratic cost; for oversized middles retain exact tokens on either flank.
    const rows = endA - i + 1, cols = endB - j + 1;
    if (rows > 1 && cols > 1 && rows * cols <= 1_000_000) {
      const lcs = new Uint32Array(rows * cols);
      const start = i;
      for (let x = endA - 1; x >= i; x--) {
        for (let y = endB - 1; y >= j; y--) {
          const k = (x - start) * cols + y - start;
          lcs[k] = a[x] === b[y] ? 1 + lcs[k + cols + 1] : Math.max(lcs[k + cols], lcs[k + 1]);
        }
      }
      while (i < endA && j < endB) {
        const k = (i - start) * cols + j - start;
        if (a[i] === b[j]) { add('same', a[i++]); j++; }
        else if (lcs[k + cols] >= lcs[k + 1]) add('del', a[i++]);
        else add('ins', b[j++]);
      }
    }
    add('del', a.slice(i, endA).join(''));
    add('ins', b.slice(j, endB).join(''));
    add('same', a.slice(endA).join(''));
    return out;
  }

  function parse(draft, responseText, mode = 'optimize') {
    function requireThat(ok, label) { if (!ok) throw new Error(`Invalid review: ${label}.`); }
    const nonblank = s => typeof s === 'string' && !!s.trim();
    function fields(obj, keys) {
      requireThat(obj && typeof obj === 'object' && !Array.isArray(obj) &&
        keys.length === Object.keys(obj).length && keys.every(k => Object.hasOwn(obj, k)), 'unexpected fields');
    }
    requireThat(Object.hasOwn(methods, mode), 'unknown mode');
    requireThat(typeof responseText === 'string', 'expected JSON text');
    const review = JSON.parse(responseText);
    fields(review, ['text', 'missingContext', 'ambiguity', 'constraints', 'techniques']);
    const {text, missingContext, ambiguity, constraints, techniques} = review;
    checkSuggestion(draft, text);
    for (const list of [missingContext, ambiguity, constraints]) requireThat(Array.isArray(list) && list.every(nonblank), 'expected nonempty strings in list');
    requireThat(constraints.every(c => draft.includes(c)), 'constraint must quote the draft');
    requireThat(Array.isArray(techniques), 'expected techniques list');
    const verifiedTechniques = [];
    const changes = [];
    let left = 0, right = 0, change;
    for (const {kind, text: part} of techniques.length ? diff(draft, text) : []) {
      if (kind === 'same') { change = null; left += part.length; right += part.length; continue; }
      if (!change) changes.push(change = {a: left, b: right, del: 0, ins: 0});
      if (kind === 'del') { left += part.length; change.del += part.length; }
      else { right += part.length; change.ins += part.length; }
    }
    // Repeated excerpts are allowed only if an occurrence overlaps a changed span.
    function overlaps(source, quote, start, length) {
      // A contextual excerpt may touch the insertion/deletion point on its unchanged side.
      const pad = length ? quote.length - 1 : quote.length;
      return source.slice(Math.max(0, start - pad), start + length + pad).includes(quote);
    }
    for (const t of techniques) {
      fields(t, ['id', 'before', 'after', 'why']);
      requireThat(methods[mode].includes(t.id) && nonblank(t.why), 'unsupported technique or missing explanation');
      requireThat(typeof t.before === 'string' && typeof t.after === 'string', 'expected text excerpts');
      // Explanatory metadata must not veto a fidelity-checked rewrite.
      if (t.before !== t.after && changes.some(c =>
        (t.before ? overlaps(draft, t.before, c.a, c.del) : !c.del) &&
        (t.after ? overlaps(text, t.after, c.b, c.ins) : !c.ins))) verifiedTechniques.push(t);
    }
    return {text, missingContext, ambiguity, constraints, techniques: verifiedTechniques};
  }
  return Object.freeze({request, parse, diff});
})();

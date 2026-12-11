'use strict';
// Fixed references only; never open a URL provided by a model.
const methodEvidence = Object.freeze({
  visual: ['Make a visual quality observable', 'Google’s Imagen guide illustrates how descriptive subject and style cues guide generation. These cues suggest one way to express the requested quality; they are not new requirements.'],
  clarity: ['Clarify the instruction', 'OpenAI recommends explicit instructions. Zhou et al. (APE) found that instruction choice affected task scores; they tested candidates against a metric. Promptly does not run that experiment or assume shorter is better.'],
  structure: ['Group existing requirements', 'Liu et al., Lost in the Middle: information position affected retrieval in long inputs. Grouping requirements is a design choice, not a proven gain for every draft.'],
  example: ['Use a supplied example', 'Brown et al., Language Models are Few-Shot Learners: examples helped GPT-3 on several tasks, with uneven results. Use examples you supplied, not invented ones.'],
});
function sampleReview(original, text) {
  return PromptReview.parse(original,JSON.stringify({text,
    missingContext:['Which report should the AI summarize? Attach it or paste its text when you use the prompt.'],
    ambiguity:[], constraints:['Keep it under 80 words.'], techniques:[{id:'clarity',before:'Make a summary of',after:'Summarize',why:'A direct verb names the same deliverable without the extra wording.'}]}));
}
function renderDesktopReview(original, text, report, changes, analysis) {
  const node = (tag,value) => { const n = document.createElement(tag); n.textContent = value; return n; };
  const parts = document.createDocumentFragment();
  for (const part of PromptReview.diff(original,text)) parts.append(part.kind === 'same' ? document.createTextNode(part.text) : node(part.kind,part.text));
  changes.replaceChildren(parts);
  analysis.replaceChildren();
  if (!report || text !== report.text) {
    analysis.textContent = report ? 'You edited the optimized prompt. The diff is current; the earlier explanation no longer applies.' : 'This saved edit has no explanation. Improve the original again to generate one.';
    return;
  }
  analysis.append(node('h2','Review notes'),node('p','These are suggestions to check, not additional requirements. Add any missing details to your original and improve it again.'));
  for (const [label,items,empty] of [
    ['Missing context', report.missingContext,'No missing information identified.'],
    ['Ambiguity', report.ambiguity,'No ambiguity identified.'],
    ['Explicit constraints',report.constraints,'No explicit constraints identified.'],
  ]) {
    analysis.append(node('h3',label));
    if (items.length) { const list = node('ul',''); for (const item of items) { const li = node('li',item); if (items === report.constraints) li.append(document.createTextNode(text.includes(item) ? ' · kept verbatim' : ' · wording changed; check the meaning')); list.append(li); } analysis.append(list); }
    else analysis.append(node('p',empty));
  }
  analysis.append(node('h3','Techniques applied'));
  if (!report.techniques.length) analysis.append(node('p', original === text ? 'None. The optimized prompt is identical to the original.' : 'No technique explanation could be verified. The highlights above show the actual edits.'));
  for (const t of report.techniques) {
    const [label,evidence] = methodEvidence[t.id];
    analysis.append(node('strong',label),node('blockquote',`${t.before ? `“${t.before}”` : '(nothing)'} → ${t.after ? `“${t.after}”` : '(removed)'}`),node('p',t.why));
    const details = node('details',''); details.append(node('summary','Evidence and limits'),node('p',evidence));
    const button = node('button','Open source'); button.dataset.source = t.id;
    button.addEventListener('click',() => desktop.source(t.id).catch(err => status(err.message)));
    details.append(button);
    if (t.id === 'clarity') {
      const paper = node('button','Read instruction study'); paper.dataset.source = 'instructionStudy';
      paper.addEventListener('click',() => desktop.source('instructionStudy').catch(err => status(err.message)));
      details.append(paper);
    }
    analysis.append(details);
  }
}

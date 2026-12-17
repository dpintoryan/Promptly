# Design notes for the local editor

These notes are the brief for the version in this repository. They describe the hosted product’s limits and the editor that replaced it. The Chrome extension, Mac app, and Windows app are the result. Where a sentence below talks about an older README or a change still to make, it is talking about that earlier revision. The README and the code are the source of truth for what runs today.

**Recommendation:** Keep Promptly a downloadable, open-source editor. Make its main action **Improve this draft**: the user invokes it where they write, reviews one suggested edit, and decides whether to use it. Keep the popup for people who prefer to paste. Borrow the useful part of Grammarly, editing in context, without watching every keystroke or operating a paid service.

## What the brief changed

Baseline: [Promptly v2.0.0 source, commit `42bb16e`](https://github.com/dpintoryan/Promptly/tree/42bb16e).

| Today | Consequence | Decision |
|---|---|---|
| `manifest.json` defines a toolbar popup. `popup.html` asks users to choose between TCRTE, Chain-of-Thought, and Few-Shot. | Someone drafting on another page has to move text into the popup, understand the labels, and copy the result back. | Default to a light edit. Keep structured rewrites and examples as optional choices, explained by outcome. |
| `popup.js` removes angle-bracketed text before sending a draft. | “Return `<invoice_id>` unchanged” can lose the very constraint the user wants preserved. | Treat the draft as plain text throughout input, preview, and history. Test literal preservation before adding inline editing. |
| The [README](https://github.com/dpintoryan/Promptly/blob/42bb16e/README.md) says both prompts are executed to compare output tokens. `perfectPrompt()` actually makes one rewrite request. The install command also contains `YOUR_USERNAME`. | Users cannot tell what will run or cost money, and the documented clone command will not install this repo. | Fix the docs rather than adding two paid calls. Output length alone does not establish quality. |
| `popup.js` waits for provider settings, model, key, and history in sequence at startup. `providers.js` waits for a complete response. | Local reads delay readiness; while the provider works, the user sees only a loading state. | Measure editor readiness separately from provider time. Load only what the editor needs, then address the longer wait. |

## The proposed experience

A user types **“Draft a reply declining Tuesday. Under 80 words. Don’t give a reason.”** They select the draft and invoke Promptly. A preview shows what changed, with **Use edit**, **Keep original**, and **Copy**. A rewrite that invents a scheduling conflict fails even if it reads more smoothly. If the original is already clear, “Keep as written” is a useful result.

Start with people who already write prompts in a browser: occasional users who want clearer wording and repeat users whose code, examples, and formatting must survive an edit. These are hypotheses, not findings. Before building inline support, ask five users across those groups to install v2 and improve a recent non-sensitive prompt. Observe where they stop, what they copy back, and which edits they reverse. Give them the same task with a clickable preview. If setup is the main obstacle rather than moving text, fix setup before expanding browser integration.

## Delivery order

1. **Make the standalone release trustworthy.** Correct the README, publish a versioned ZIP, and test the unzip → Load unpacked path in a fresh Chrome profile. Before a live rewrite, name the selected provider and explain that it receives the submitted text and may charge the user's key. Keep keys on-device; offer history off, clear history, and remove key as separate controls. Preserve existing settings, keys, and favorites on upgrade. Exit when an upgrading user can still open an old favorite.
2. **Ship the better editor in the popup first.** Separate rewrite instructions from UI handling in `popup.js`. Default to “Clarify” (keep facts, voice, literals, and constraints); put “Add structure” and “Match my example” behind a selector. Do not invent missing context. Show original and editable suggestion together, highlight changed text locally, and retain the draft on errors. Render user and provider text with text nodes rather than HTML interpolation. Exit when fixture tests cover unchanged drafts, code, placeholders, explicit limits, and missing context, and all review actions work by keyboard.
3. **Pilot editing in place.** Add a user-invoked extension command using temporary active-tab access. Start with selected text in plain textareas; read only the selection, never the surrounding page or a password field. Keep provider calls and keys in the extension context. Replace text only after acceptance and only if the target and selection still match; support undo. If a site uses an unsupported rich editor or the draft changed during the request, offer Copy instead. Avoid persistent all-sites access. Ship behind a toggle until pilot users complete select → review → apply without losing text; keep the popup available on every release.
4. **Tune provider performance and cut a release.** Keep the current provider adapters in `providers.js`. Verify their model IDs at release time instead of assuming one model is fastest or cheapest for everyone. Compare a fast and a higher-quality option on the same prompts before changing any default. Make the first optimizations independent of provider: combine startup settings reads, load history on demand, and guard both shortcut and button submissions with one in-flight request flag. Add cancellation and timeouts; preserve the draft and make retries explicit. Pilot streaming on one adapter only if measured wait warrants it. Never apply or save an incomplete stream as a finished rewrite.

## How to decide whether the update is better

Record the v2 baseline before changing the UI. Use a small checked-in set of non-sensitive prompts covering writing, coding, formatting, and already-clear requests. Run both versions in the same Chrome profile configuration. Use mock provider responses for repeatable UI tests and a capped, manual live-provider run for model comparisons. The following are **release targets**, not claims about current performance:

| Measure | Proposed gate |
|---|---|
| Time from starting a rewrite task to a usable prompt in the original field | In a counterbalanced pilot using comparable tasks, median completion time at least 25% lower than v2, with no lost drafts or unintended replacements. |
| Fidelity and usefulness | Every must-keep literal and explicit constraint passes fixture review. In blind paired review across 30 drafts, users prefer the new edit on more drafts than they prefer v2; record ties, invented details, and reasons for rejection. |
| Responsiveness | Across 50 cold popup opens on a named reference machine, p95 time to editable input under 300 ms. Measure live click-to-first-visible-text and click-to-completion separately by provider/model; report median and p95 with sample size. Do not count a spinner as visible text. |
| Calls and cost | One request per explicit rewrite, zero while typing, no duplicate on repeated shortcut presses. Record input/output usage when the provider returns it; label missing usage unknown. Compare cost per accepted rewrite, not tokens saved in a hypothetical answer. |

Use local development timings and consenting pilot observations, not default telemetry. Publish the measurements, tested provider/model pairs, known editor limitations, and upgrade steps with the ZIP. Defer subscriptions, a hosted proxy, continuous background rewriting, and broad rich-editor support until user evidence justifies their cost and permissions.

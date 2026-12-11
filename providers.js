// ============================================================
//  providers.js
//  All provider definitions, API call logic, and response
//  parsing. Each provider has its own auth and request format.
// ============================================================

// General text models checked against the public API docs on 2026-12-11.
// previousModels tracks picker history, not every alias the provider ever served.
const PROVIDERS = {
  openai: {
    id:           "openai",
    name:         "OpenAI",
    icon:         "⬡",
    color:        "#10a37f",
    models:       ["gpt-6-luna", "gpt-6.3-astra"],
    defaultModel: "gpt-6-luna",
    previousModels: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo"],
    placeholder:  "sk-...",
    docsUrl:      "https://platform.openai.com/api-keys",
  },
  anthropic: {
    id:           "anthropic",
    name:         "Anthropic",
    icon:         "◈",
    color:        "#d97757",
    models:       ["claude-sonnet-5-5", "claude-haiku-5-5"],
    defaultModel: "claude-sonnet-5-5",
    previousModels: ["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5-20251001"],
    placeholder:  "sk-ant-...",
    docsUrl:      "https://console.anthropic.com/account/keys",
  },
  gemini: {
    id:           "gemini",
    name:         "Google Gemini",
    icon:         "✧",
    color:        "#4285f4",
    models:       ["gemini-4-hydrogen", "gemini-4-neon"],
    defaultModel: "gemini-4-hydrogen",
    previousModels: ["gemini-2.0-flash", "gemini-1.5-pro", "gemini-1.5-flash"],
    placeholder:  "AIza...",
    docsUrl:      "https://aistudio.google.com/app/apikey",
  },
  deepseek: {
    id:           "deepseek",
    name:         "DeepSeek",
    icon:         "◎",
    color:        "#6366f1",
    models:       ["deepseek-flash", "deepseek-v4-pro"],
    defaultModel: "deepseek-flash",
    previousModels: ["deepseek-chat", "deepseek-reasoner"],
    placeholder:  "sk-...",
    docsUrl:      "https://platform.deepseek.com/api_keys",
  },
  grok: {
    id:           "grok",
    name:         "Grok (xAI)",
    icon:         "✕",
    color:        "#ffffff",
    models:       ["grok-4.3", "grok-4.7"],
    defaultModel: "grok-4.3",
    previousModels: ["grok-2-latest", "grok-2-vision-latest"],
    placeholder:  "xai-...",
    docsUrl:      "https://console.x.ai/",
  },
};

function selectedCurrentModel(id, saved) {
  if (!Object.hasOwn(PROVIDERS, id)) throw new Error("Unknown provider.");
  const { models, previousModels, defaultModel } = PROVIDERS[id];
  if (typeof saved !== "string" || !saved.trim()) return defaultModel;
  return previousModels.includes(saved) && !models.includes(saved) ? defaultModel : saved;
}
// ── Unified API call ──────────────────────────────────────────
// A completed request returns { text, inputTokens, outputTokens }; null means unknown.
async function callProvider(providerId, apiKey, model, systemPrompt, userMessage, maxTokens = 1024, signal) {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason?.name === "TimeoutError"
    ? signal.reason : new DOMException("Request cancelled.", "AbortError"));
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("Provider request timed out.", "TimeoutError")), 60000);
  try {
    controller.signal.throwIfAborted();
    const args = [apiKey, model, systemPrompt, userMessage, maxTokens, controller.signal];
    let result;
    switch (providerId) {
      case "openai": case "deepseek": case "grok":
        result = await callOpenAICompatible(providerId, ...args); break;
      case "anthropic": result = await callAnthropic(...args); break;
      case "gemini": result = await callGemini(...args); break;
      default: throw new Error("Unknown provider.");
    }
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

function requireCompletion(reason, complete, truncated) {
  if (truncated.includes(reason)) {
    const error = new Error("Provider output was truncated. No suggestion is available.");
    error.name = "TruncationError";
    throw error;
  }
  if (!complete.includes(reason)) throw new Error("Provider did not return a complete suggestion.");
}

function providerResult(text, input, output) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Provider returned no suggestion.");
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  return { text, inputTokens: count(input), outputTokens: count(output) };
}

// ── OpenAI-compatible (OpenAI, DeepSeek, Grok) ───────────────
async function callOpenAICompatible(providerId, apiKey, model, systemPrompt, userMessage, maxTokens, signal) {
  const endpoints = {
    openai:   "https://api.openai.com/v1/chat/completions",
    deepseek: "https://api.deepseek.com/v1/chat/completions",
    grok:     "https://api.x.ai/v1/chat/completions",
  };

  const limits = providerId === "deepseek" ? { max_tokens: maxTokens } : { max_completion_tokens: maxTokens };
  // Small rewrite budgets favor little/no reasoning. Don't send model-specific flags to custom IDs.
  if (PROVIDERS[providerId].models.includes(model)) {
    if (providerId === "deepseek") limits.thinking = { type: "disabled" };
    else limits.reasoning_effort = ["gpt-6-luna", "grok-4.3"].includes(model) ? "none" : "low";
  }
  const response = await (globalThis.promptlyDesktop?.fetch ?? fetch)(endpoints[providerId], {
    method: "POST",
    signal,
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      ...limits,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user",   content: userMessage  },
      ],
    }),
  });

  await checkErrors(response, providerId);
  const data = await response.json();
  const choice = data.choices?.[0];
  requireCompletion(choice?.finish_reason, ["stop"], ["length"]);
  if (choice.message?.refusal || choice.message?.tool_calls) throw new Error("Provider did not supply a rewrite.");
  return providerResult(choice.message?.content, data.usage?.prompt_tokens, data.usage?.completion_tokens);
}

// ── Anthropic ─────────────────────────────────────────────────
async function callAnthropic(apiKey, model, systemPrompt, userMessage, maxTokens, signal) {
  const response = await (globalThis.promptlyDesktop?.fetch ?? fetch)("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal,
    headers: {
      "Content-Type":      "application/json",
      "x-api-key":         apiKey,
      "anthropic-version": "2026-10-21",
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      ...(model === "claude-sonnet-5-5" ? { thinking: { type: "between_tools" } } : {}),
      ...(PROVIDERS.anthropic.models.includes(model) ? { output_config: { effort: "low" } } : {}),
      system:   systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    }),
  });

  await checkErrors(response, "anthropic");
  const data = await response.json();
  requireCompletion(data.stop_reason, ["end_turn", "stop_sequence"], ["max_tokens", "model_context_window_exceeded"]);
  if (!Array.isArray(data.content) || !data.content.every(p =>
    p?.type === "thinking" || p?.type === "redacted_thinking" || (p?.type === "text" && typeof p.text === "string"))) {
    throw new Error("Provider returned unexpected content.");
  }
  return providerResult(data.content.filter(p => p.type === "text").map(p => p.text).join(""), data.usage?.input_tokens, data.usage?.output_tokens);
}

// ── Google Gemini ─────────────────────────────────────────────
async function callGemini(apiKey, model, systemPrompt, userMessage, maxTokens, signal) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const response = await (globalThis.promptlyDesktop?.fetch ?? fetch)(url, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userMessage }] }],
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(PROVIDERS.gemini.models.includes(model) ? { thinkingConfig: { thinkingLevel: "LOW" } } : {}),
      },
    }),
  });

  await checkErrors(response, "gemini");
  const data = await response.json();
  const candidate = data.candidates?.[0];
  requireCompletion(candidate?.finishReason, ["STOP"], ["MAX_TOKENS"]);
  const parts = candidate.content?.parts;
  if (data.promptFeedback?.blockReason || !Array.isArray(parts) || !parts.every(p => typeof p?.text === "string")) {
    throw new Error("Provider returned blocked or unexpected content.");
  }
  return providerResult(parts.filter(p => !p.thought).map(p => p.text).join(""),
    data.usageMetadata?.promptTokenCount, data.usageMetadata?.candidatesTokenCount);
}

// ── Error handler ─────────────────────────────────────────────
async function checkErrors(response, providerId) {
  if (response.ok) return;

  const providerName = PROVIDERS[providerId]?.name || providerId;
  let message;

  try {
    const err = await response.json();
    // Each provider has a different error structure
    message = err?.error?.message        // OpenAI, DeepSeek, Grok
           || err?.error?.errors?.[0]?.message  // Gemini
           || (err?.type ? `${err.type}: ${err.message}` : null) // Anthropic
           || `HTTP ${response.status}`;
  } catch {
    message = `HTTP ${response.status}`;
  }

  if (response.status === 401) throw new Error(`Invalid ${providerName} API key. Please check your key.`);
  if (response.status === 429) throw new Error(`${providerName} rate limit reached. Please wait and try again.`);
  if (response.status === 402 || response.status === 403) throw new Error(`${providerName} billing or permissions issue. Check your account.`);
  throw new Error(`${providerName} error: ${message}`);
}

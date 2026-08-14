/**
 * Shared LLM call helper with a low-cost fallback provider.
 *
 * All nine AI features in this app (DCF assumption generation in claude.ts,
 * plus explain_assumption/ask_cell/interview/memo/qc/scenario_diff/
 * explain_statement/executive_summary/copilot in ai-explain/route.ts) called
 * DeepSeek directly and independently, with no fallback. When the DeepSeek
 * account's balance hit zero (confirmed 2026-08-06 by calling the key
 * directly: 402 "Insufficient Balance"), every one of them broke at once —
 * and unlike PDR's Scout feature, which got this same fix first, there was no
 * graceful degradation. A failed call surfaced as raw error text rendered
 * inside the UI as if it were the AI's own reply (see AnalystCopilot.tsx,
 * which renders `data.result ?? data.error` with no distinction between them).
 *
 * This app is low-volume — a handful of calls per analyst session, not a bulk
 * sweep — so a free-tier fallback provider is safe here in exactly the way it
 * would not be for a high-throughput job (that lesson came from PDR's KPI
 * extraction pipeline stalling for days on Gemini's free-tier rate limit).
 *
 * COPILOT_FALLBACK_GEMINI_API_KEY is deliberately its own variable, not a
 * reuse of any other Gemini key in this codebase — enabling this fallback
 * must never have a side effect on anything else that might someday use
 * Gemini here, mirroring the same decoupling used for PDR's Scout fallback.
 */

const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const GEMINI_MODEL = "gemini-flash-lite-latest";

export interface ChatMessage {
  role: string;
  content: string;
}

class ProviderError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

async function callProvider(
  url: string,
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  maxTokens: number
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, max_tokens: maxTokens, messages }),
    });
  } catch (networkErr) {
    // No status at all: fetch itself failed (DNS, connection refused, timeout).
    throw new ProviderError(
      `network error calling ${model}: ${networkErr instanceof Error ? networkErr.message : networkErr}`
    );
  }
  if (!res.ok) {
    const body = await res.text();
    throw new ProviderError(`${model} ${res.status}: ${body}`, res.status);
  }
  const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
  return data.choices?.[0]?.message?.content ?? "";
}

/**
 * Failure classes worth retrying on a second provider: rate limits (429),
 * quota/balance exhaustion (402), server errors (5xx), and network failures
 * (no status at all — the request never got a response). NOT included: the
 * provider answered but the response was otherwise unusable — that's the
 * provider's output being wrong, and a second provider can't fix that; each
 * call site already handles its own JSON-parse fallback for that case.
 */
function isFallbackWorthy(err: unknown): boolean {
  const status = err instanceof ProviderError ? err.status : undefined;
  if (status === undefined) return true;
  return status === 402 || status === 429 || status >= 500;
}

/**
 * Sends `messages` to DeepSeek; on a fallback-worthy failure, retries once via
 * the Gemini fallback if COPILOT_FALLBACK_GEMINI_API_KEY is configured.
 * Throws the *original* DeepSeek error if no fallback is configured, or the
 * fallback also fails — the caller's existing catch-all error handling in
 * ai-explain/route.ts (`{ error: err.message }`, 500) is unchanged.
 */
export async function callLLM(messages: ChatMessage[], maxTokens = 2000): Promise<string> {
  const deepseekKey = process.env.DEEPSEEK_API_KEY;
  if (!deepseekKey) throw new Error("DEEPSEEK_API_KEY is not configured");

  try {
    return await callProvider(DEEPSEEK_URL, deepseekKey, "deepseek-chat", messages, maxTokens);
  } catch (err) {
    if (!isFallbackWorthy(err)) throw err;
    const fallbackKey = process.env.COPILOT_FALLBACK_GEMINI_API_KEY;
    if (!fallbackKey) throw err;
    const reason = err instanceof Error ? err.message.slice(0, 100) : String(err);
    console.log(`[llm] deepseek-chat failed (${reason}) — retrying via fallback ${GEMINI_MODEL}`);
    return await callProvider(GEMINI_URL, fallbackKey, GEMINI_MODEL, messages, maxTokens);
  }
}

/** Convenience wrapper for the common single-user-message call sites. */
export async function callLLMWithPrompt(prompt: string, maxTokens = 2000): Promise<string> {
  return callLLM([{ role: "user", content: prompt }], maxTokens);
}

/**
 * Real LLM chat client for IdeaGraph.
 *
 * A thin, robust HTTP client for OpenAI-compatible `/chat/completions`
 * endpoints, used by every real-AI feature in the product. It performs a
 * genuine network call to a real provider (OpenAI by default, or any
 * OpenAI-compatible base URL) and parses the structured JSON response.
 *
 * Robustness properties:
 *  - connection timeout + total budget so a hung provider cannot stall a
 *    user-facing request indefinitely,
 *  - a single automatic retry with exponential backoff on transient
 *    transport errors (429/5xx/network),
 *  - JSON-mode responses are parsed defensively (fenced code blocks are
 *    tolerated); a parse failure surfaces as a typed error so callers can
 *    degrade gracefully rather than crash.
 *
 * This is intentionally an OpenAI-compatible client, which also covers
 * DeepSeek, Groq, Together, vLLM, Ollama and Azure OpenAI via `baseUrl`.
 */

import { AppError } from '../store/error';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  /** Temperature (default 0.2 — low for structured extraction). */
  temperature?: number;
  /** Max tokens in the completion (default 1024). */
  maxTokens?: number;
  /** Force the model to return JSON (`response_format: json_object`). */
  json?: boolean;
  /** Base URL, e.g. https://api.openai.com/v1 (trailing slash optional). */
  baseUrl?: string;
  apiKey: string;
  model: string;
  /** Overridable fetch for tests/injection. */
  fetchImpl?: typeof fetch;
  /** Milliseconds timeout for a single attempt (default 8000). */
  timeoutMs?: number;
}

export class AiProviderError extends AppError {
  constructor(message: string, code = 'AI_PROVIDER_ERROR', status = 502) {
    super(code, message, status);
  }
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export class ChatClient {
  constructor(private readonly opts: ChatOptions) {}

  /** One real chat.completions request. Throws AiProviderError on failure. */
  async chat(messages: ChatMessage[], overrides: Partial<ChatOptions> = {}): Promise<string> {
    const {
      apiKey,
      model,
      temperature = 0.2,
      maxTokens = 1024,
      json = false,
      timeoutMs = 8000,
    } = { ...this.opts, ...overrides };

    const body: Record<string, unknown> = {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
    };
    if (json) {
      body.response_format = { type: 'json_object' };
    }

    const url = `${(this.opts.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/chat/completions`;
    const fetchImpl = this.opts.fetchImpl ?? globalThis.fetch;

    let lastError: Error | null = null;

    // Two attempts max: original + one retry on transient failure/backoff.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await sleep(300 * attempt * attempt); // 0, 300ms backoff
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok) {
          const detail = await safeText(res);
          lastError = new AiProviderError(
            `Provider returned HTTP ${res.status}${detail ? `: ${truncate(detail, 160)}` : ''}`,
          );
          if (RETRYABLE_STATUS.has(res.status)) continue;
          throw lastError;
        }
        const data = (await res.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const content = data.choices?.[0]?.message?.content;
        if (!content) {
          throw new AiProviderError('Provider returned an empty completion');
        }
        return content;
      } catch (err) {
        if (err instanceof AiProviderError) {
          // Already a typed error. Retry transient, otherwise propagate.
          if (
            err.status === 429 ||
            (RETRYABLE_STATUS.has(err.status) && attempt === 0)
          ) {
            lastError = err;
            continue;
          }
          throw err;
        }
        // Network / abort / JSON error.
        const aborted = err instanceof Error && err.name === 'AbortError';
        lastError = new AiProviderError(
          aborted ? `Provider timed out after ${timeoutMs}ms` : `Unable to reach AI provider: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
        if (aborted) throw lastError;
        // Transient network failure — allow one retry.
        continue;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError ?? new AiProviderError('Unable to reach AI provider');
  }

  /** One chat call strictly parsed as a JSON value. Throws AiProviderError. */
  async chatJSON<J>(messages: ChatMessage[], overrides: Partial<ChatOptions> = {}): Promise<J> {
    const raw = await this.chat(messages, { ...overrides, json: true });
    const parsed = tryParseJson(raw);
    if (parsed === undefined) {
      throw new AiProviderError('AI provider returned non-JSON output');
    }
    return parsed as J;
  }
}

/** Best-effort: parse JSON that may be wrapped in ```json fenced blocks. */
export function tryParseJson(raw: string): unknown {
  let cleaned = raw.trim();
  // Strip a leading ````json ... ```` fence if present.
  const fence = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) cleaned = fence[1].trim();
  // Some models prepend prose — try to locate the outermost JSON object/array.
  const brace = cleaned.indexOf('{');
  const square = cleaned.indexOf('[');
  let start = -1;
  if (brace === -1 && square === -1) return undefined;
  if (brace === -1) start = square;
  else if (square === -1) start = brace;
  else start = Math.min(brace, square);
  cleaned = cleaned.slice(start);
  // Strip trailing non-JSON by trimming the last balanced bracket + anything.
  try {
    return JSON.parse(cleaned);
  } catch {
    /* fall through to bracket scanning below */
  }
  // Harder attempt: iterate from the first bracket and try truncating at the
  // last matching closing bracket.
  for (let i = cleaned.length; i > 0; i--) {
    const chunk = cleaned.slice(0, i);
    try {
      return JSON.parse(chunk);
    } catch {
      /* keep shrinking */
    }
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

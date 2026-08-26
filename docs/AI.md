# AI System

## Provider order

IdeaGraph uses the following decision tree:

1. If `OPENROUTER_API_KEY` is configured, use OpenRouter.
2. If `AI_PROVIDER=openrouter` is set, use OpenRouter even with a generic key name.
3. If an OpenRouter-format `AI_API_KEY` begins with `sk-or-`, use OpenRouter.
4. Otherwise, a configured `AI_API_KEY` uses the OpenAI-compatible endpoint.
5. With no usable external key, use the local deterministic engine.

The default OpenRouter model is:

```text
nvidia/nemotron-3-ultra-550b-a55b:free
```

## OpenRouter configuration

```env
AI_PROVIDER=auto
OPENROUTER_API_KEY=your-openrouter-key
AI_TIMEOUT_MS=8000
```

`AI_BASE_URL` and `AI_CHAT_MODEL` can override the endpoint and model for compatible providers.

## External request behavior

The shared chat client:

- sends OpenAI-compatible `/chat/completions` requests;
- uses bearer authentication;
- supports JSON response mode;
- applies a per-attempt timeout;
- retries transient network, 429, and 5xx failures once;
- parses fenced or lightly contaminated JSON defensively;
- never sends passwords or authentication tokens as graph content.

Only graph metadata such as titles, descriptions, tags, and candidate references is included in AI prompts.

## Local fallback

The deterministic engine uses transparent heuristics:

- keyword overlap;
- tag Jaccard similarity;
- direct graph neighbors;
- title matches.

If an external response times out, is unreachable, is malformed, or contains no valid candidate references, the feature returns local results instead of failing the user workflow.

## Features

- semantic related-node ranking;
- auto-tagging;
- duplicate clustering;
- relationship suggestions;
- graph and node summaries.

The `/ai/status` endpoint and the Inspector badge distinguish `REAL AI` from `LOCAL ENGINE`.

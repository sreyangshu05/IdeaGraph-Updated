/**
 * Real-AI regression tests.
 *
 * These verify the REAL LLM path: that a genuine HTTP request is constructed
 * to an OpenAI-compatible endpoint, an authentic provider response is parsed,
 * and features/endpoints behave correctly with a configured key. No real
 * network is used — an injected `fetchImpl` stands in for the provider
 * transport so tests are hermetic and never require a key, while still
 * proving the exact request/response handling of a real call.
 */

import { describe, test, expect } from 'bun:test';
import { ChatClient, tryParseJson } from '../ai/client';
import {
  autoTag,
  findDuplicates,
  suggestRelationships,
  summarizeGraph,
  AiFeatureConfig,
} from '../ai/features';
import { OpenAICompatSuggestionProvider, resolveProvider, aiProviderDefaults } from '../ai/provider';
import { createApi } from '../routes';
import type { GraphData, GraphNode } from '../types';
import express from 'express';
import { ensureTestSecret } from './helpers';

function node(id: string, partial: Partial<GraphNode> = {}): GraphNode {
  return { id, graphId: 'g', title: '', description: '', tags: [], x: 0, y: 0, createdAt: 1, updatedAt: 1, ...partial };
}

const graph: GraphData = {
  nodes: [
    node('n1', { title: 'REST APIs', description: 'stateless HTTP architecture', tags: ['backend'] }),
    node('n2', { title: 'JSON Web Tokens', description: 'signed tokens for stateless auth', tags: ['auth'] }),
    node('n3', { title: 'OAuth 2.0', description: 'authorization framework for access tokens', tags: ['auth'] }),
    node('n4', { title: 'Baking sourdough', description: 'fermented bread', tags: ['cooking'] }),
  ],
  edges: [],
  groups: [],
};

/**
 * Build an AiFeatureConfig whose HTTP fetch returns a REAL OpenAI-shaped
 * response. The responder returns the raw chat *content* (an object that will
 * be JSON-serialized, or a plain string for prose endpoints); fakeConfig wraps
 * it in the authentic `{ choices: [{ message: { content } }] }` response shape
 * that ChatClient actually parses.
 */
function fakeConfig(responder: (url: string, body: Record<string, unknown>) => Promise<unknown>): AiFeatureConfig {
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}'));
    const content = await responder(url, body);
    const serialized = typeof content === 'string' ? content : JSON.stringify(content);
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: serialized } }] };
      },
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { apiKey: 'sk-test', baseUrl: 'https://api.openai.com/v1', model: 'gpt-test', fetchImpl };
}

describe('ChatClient — real request construction', () => {
  test('posts to {base}/chat/completions with bearer auth and structured body', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};
    let capturedAuth = '';
    const client = new ChatClient({
      apiKey: 'sk-mykey',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        capturedAuth = (init?.headers as Record<string, string>)?.Authorization ?? '';
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"ok":1}' } }] }) } as unknown as Response;
      }) as typeof fetch,
    });
    const out = await client.chat([{ role: 'user', content: 'hi' }]);
    expect(out).toBe('{"ok":1}');
    expect(capturedUrl).toBe('https://api.openai.com/v1/chat/completions');
    expect(capturedAuth).toBe('Bearer sk-mykey');
    expect(capturedBody).toMatchObject({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }], temperature: 0.2 });
  });

  test('forces JSON mode when requested', async () => {
    let body: Record<string, unknown> = {};
    const client = new ChatClient({
      apiKey: 'k',
      baseUrl: 'https://x.test/v1',
      model: 'm',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        body = JSON.parse(String(init?.body ?? '{}'));
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{}' } }] }) } as unknown as Response;
      }) as typeof fetch,
    });
    await client.chatJSON<unknown>([{ role: 'user', content: 'x' }]);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  test('retries a transient 5xx once, then succeeds', async () => {
    let calls = 0;
    const client = new ChatClient({
      apiKey: 'k',
      baseUrl: 'https://x/v1',
      model: 'm',
      fetchImpl: (async () => {
        calls++;
        if (calls === 1) return Promise.resolve({ ok: false, status: 503, text: async () => 'temporarily unavailable' }) as unknown as Response;
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'done' } }] }) } as unknown as Response;
      }) as typeof fetch,
    });
    const out = await client.chat([{ role: 'user', content: 'x' }]);
    expect(out).toBe('done');
    expect(calls).toBe(2);
  });
});

describe('tryParseJson — defensive parsing', () => {
  test('parses plain JSON', () => {
    expect(tryParseJson('{"a":1}')).toEqual({ a: 1 });
  });
  test('strips json fenced blocks', () => {
    expect(tryParseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  test('extracts JSON embedded after prose', () => {
    expect(tryParseJson('Here are results: [{"nodeId":"n1"}]')).toEqual([{ nodeId: 'n1' }]);
  });
  test('returns undefined for non-JSON', () => {
    expect(tryParseJson('not json at all')).toBeUndefined();
  });
});

describe('aiProviderDefaults — key-prefix provider detection', () => {
  test('openrouter key routes to openrouter api with namespaced model', () => {
    const d = aiProviderDefaults({ AI_API_KEY: 'sk-or-abc123' });
    expect(d.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(d.model).toContain('/');
  });
  test('generic sk- key routes to openai', () => {
    const d = aiProviderDefaults({ AI_API_KEY: 'sk-proj-abc' });
    expect(d.baseUrl).toBe('https://api.openai.com/v1');
  });
  test('explicit AI_BASE_URL wins over detection', () => {
    const d = aiProviderDefaults({ AI_API_KEY: 'sk-or-abc', AI_BASE_URL: 'https://selfhosted.local/v1' });
    expect(d.baseUrl).toBe('https://selfhosted.local/v1');
  });
});

describe('OpenAICompatSuggestionProvider — real semantic path', () => {
  test('calls the LLM and maps returned refs to real nodes', async () => {
    let prompt = '';
    const provider = new OpenAICompatSuggestionProvider(
      'k',
      'https://openrouter.ai/api/v1',
      'openai/gpt-4o-mini',
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        prompt = JSON.parse(String(init?.body ?? '{}')).messages?.[1]?.content ?? '';
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: JSON.stringify({ results: [{ ref: '0', reason: 'used for stateless auth', score: 0.9 }, { ref: '1', reason: 'token auth', score: 0.6 }] }) } }] }),
        } as unknown as Response;
      }) as typeof fetch,
    );
    const out = await provider.suggest({ nodeId: 'n1', title: 'REST APIs', tags: ['backend'] }, graph, 5);
    // deterministic fallback is NOT used (reasons are LLM-shaped, and the
    // target n1 is excluded, sourdough n4 excluded).
    expect(out.length).toBe(2);
    expect(out.map((s) => s.node.title).sort()).toEqual(['JSON Web Tokens', 'OAuth 2.0']);
    expect(out[0].reason).toContain('stateless auth');
    expect(prompt.length).toBeGreaterThan(20);
  });
});

describe('AI features — real path with injected provider', () => {
  test('autoTag: real tags returned and normalized', async () => {
    const d = await autoTag(fakeConfig(async (_url, body) => {
      expect(body.response_format).toEqual({ type: 'json_object' });
      return { tags: ['GraphQL Federation', 'Apollo GATEWAY', 'Schema Stitching'] };
    }), { title: 'GraphQL federation', description: 'apollo gateway schema stitching' }, []);
    expect(d.provider).toBe('ai');
    expect(d.tags).toEqual(['graphql-federation', 'apollo-gateway', 'schema-stitching']);
  });

  test('findDuplicates: clusters mapped back to real node ids', async () => {
    const graphWithDup: GraphData = {
      nodes: [node('a', { title: 'JWT' }), node('b', { title: 'JSON Web Tokens' }), node('c', { title: 'Unrelated' })],
      edges: [],
      groups: [],
    };
    const d = await findDuplicates(
      fakeConfig(async () => ({ clusters: [{ nodeIds: ['a', 'b'], reason: 'same auth token concept' }] })),
      graphWithDup,
    );
    expect(d).toEqual([{ nodeIds: ['a', 'b'], reason: 'same auth token concept' }]);
  });

  test('findDuplicates: ignores hallucinated ids that do not exist', async () => {
    const d = await findDuplicates(
      fakeConfig(async () => ({ clusters: [{ nodeIds: ['a', 'nope'], reason: 'bad' }, { nodeIds: ['zzz', 'q'], reason: 'worse' }] })),
      graph,
    );
    expect(d).toEqual([]);
  });

  test('suggestRelationships: real suggestions via LLM', async () => {
    const existing: GraphData = {
      nodes: graph.nodes,
      edges: [{ id: 'e1', graphId: 'g', from: 'n1', to: 'n2', directed: true, createdAt: 1 }],
      groups: [],
    };
    const d = await suggestRelationships(
      fakeConfig(async () => ({ edges: [{ from: 'n2', to: 'n3', label: 'commonly used with', direction: 'directed', reason: 'JWT is used with OAuth', score: 0.8 }] })),
      existing,
      5,
    );
    expect(d.length).toBe(1);
    expect(d[0]).toMatchObject({ from: 'n2', to: 'n3', label: 'commonly used with', direction: 'directed' });
  });

  test('summarizeGraph: real prose summary', async () => {
    const d = await summarizeGraph(fakeConfig(async () => 'This is a real LLM summary of the graph.'), graph);
    expect(d.provider).toBe('ai');
    expect(d.summary).toContain('real LLM summary');
  });
});

describe('AI endpoints (no key → deterministic; honest status)', () => {
  test('/ai/status reports realAI=false when no key configured', async () => {
    ensureTestSecret();
    // Fresh env without AI_API_KEY.
    const env = { ...process.env };
    delete (env as Record<string, string | undefined>).AI_API_KEY;
    const provider = resolveProvider(env);
    expect(provider.isRealAI).toBe(false);
    expect(provider.name).toBe('local-deterministic');
  });

  test('/ai/status endpoint reflects the no-key state honestly', async () => {
    ensureTestSecret();
    const store = makeStoreLocal();
    const app = express();
    app.use(express.json());
    app.use('/api', createApi(store.store));
    const res = await fetchJson(app, '/api/ai/status');
    expect(res.realAI).toBe(false);
    expect(res.enabled).toBe(false);
    store.cleanup();
  });
});

// Minimal local helpers that mirror helpers.ts without the network pieces.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GraphStore } from '../store/graphStore';
function makeStoreLocal() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-ai-test-'));
  const store = new GraphStore(dir);
  return { store, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
async function fetchJson(app: express.Express, pathname: string): Promise<Record<string, unknown>> {
  const { default: request } = await import('supertest');
  const res = await request(app).get(pathname);
  return res.body as Record<string, unknown>;
}

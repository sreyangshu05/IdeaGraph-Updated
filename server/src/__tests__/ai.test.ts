import { describe, test, expect } from 'bun:test';
import { deterministicSuggest } from '../ai/deterministic';
import { resolveProvider } from '../ai/provider';
import type { GraphData, GraphNode } from '../types';

function node(partial: Partial<GraphNode>): GraphNode {
  return {
    id: 'x',
    graphId: 'g',
    title: '',
    description: '',
    tags: [],
    x: 0,
    y: 0,
    createdAt: 1,
    updatedAt: 1,
    ...partial,
  };
}

const graph: GraphData = {
  nodes: [
    node({ id: 'n1', title: 'Authentication', tags: ['security'] }),
    node({ id: 'n2', title: 'JWT tokens', tags: ['security'] }),
    node({ id: 'n3', title: 'House plants', tags: ['gardening'] }),
    node({ id: 'n4', title: 'OAuth flows', description: 'tokens and auth', tags: ['security', 'auth'] }),
  ],
  edges: [],
  groups: [],
};

describe('Deterministic suggestion engine', () => {
  test('ranks shared tags above unrelated nodes', () => {
    // Target shares the "security" tag with n1, n2, n4 but no tag with n3.
    const out = deterministicSuggest({ title: 'Passwords', tags: ['security'] }, graph, 5);
    expect(out.length).toBeGreaterThanOrEqual(3);
    // Every suggestion shares a tag and none are gardening.
    for (const s of out) {
      expect(s.node.tags).toContain('security');
    }
    expect(out.find((s) => s.node.id === 'n3')).toBeUndefined();
  });

  test('excludes the target node itself', () => {
    const out = deterministicSuggest({ nodeId: 'n1', title: 'Authentication' }, graph, 5);
    expect(out.find((s) => s.node.id === 'n1')).toBeUndefined();
  });

  test('returns empty when nothing matches', () => {
    const out = deterministicSuggest({ title: 'Quantum teleportation of sandwiches' }, graph, 5);
    expect(out).toEqual([]);
  });

  test('respects the limit', () => {
    const out = deterministicSuggest({ title: 'security' }, graph, 2);
    expect(out.length).toBeLessThanOrEqual(2);
  });
});

describe('Provider resolution', () => {
  test('defaults to deterministic, local provider (no AI_API_KEY)', () => {
    const provider = resolveProvider({});
    expect(provider.name).toBe('local-deterministic');
  });

  test('falls back to deterministic when openai_compat has no key', () => {
    const provider = resolveProvider({ AI_PROVIDER: 'openai_compat' });
    expect(provider.name).toBe('local-deterministic');
  });

  test('selects openai-compat only when a key is present', () => {
    const provider = resolveProvider({ AI_PROVIDER: 'openai_compat', AI_API_KEY: 'k', AI_BASE_URL: 'https://x.test/v1' });
    expect(provider.name).toBe('openai-compat');
  });

  test('defaults an OpenRouter key to the Nemotron model', () => {
    const defaults = aiProviderDefaults({ AI_API_KEY: 'sk-or-test' });
    expect(defaults.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(defaults.model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
  });

  test('explicit OpenRouter provider uses Nemotron for a generic key', () => {
    const defaults = aiProviderDefaults({ AI_PROVIDER: 'openrouter', AI_API_KEY: 'test-key' });
    expect(defaults.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(defaults.model).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
  });

  test('supports the OPENROUTER_API_KEY environment variable', () => {
    const provider = resolveProvider({ OPENROUTER_API_KEY: 'router-key' });
    expect(provider.name).toBe('openai-compat');
    expect(aiProviderDefaults({ OPENROUTER_API_KEY: 'router-key' }).model)
      .toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
  });
});

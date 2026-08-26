/**
 * Real-LLM knowledge-graph intelligence features.
 *
 * Each numbered feature operates on graph metadata and, when a real provider
 * is configured, calls an actual LLM to reason over it. When no provider is
 * configured, a deterministic fallback returns best-effort results so the
 * product never hard-depends on an external key. All fallbacks are clearly
 * scoped and never claimed to be "AI" in the UI — `/ai/status` is the source
 * of truth for whether real AI is active.
 *
 * Features:
 *   1. suggestRelated  — rank the most semantically related nodes to a target.
 *   2. autoTag         — propose tags for an untagged node from its text.
 *   3. duplicates      — cluster nodes that are likely duplicates.
 *   4. relationships   — propose edges between nodes (pair-based suggestions).
 *   5. summarize       — a prose summary of a graph / node neighbourhood.
 */

import { GraphData, GraphNode } from '../types';
import { ChatClient } from './client';
import { deterministicSuggest } from './deterministic';

export interface AutoTagResult {
  tags: string[];
  provider: 'ai' | 'local';
}

export interface DuplicateCluster {
  nodeIds: string[];
  reason: string;
}

export interface RelationshipSuggestion {
  from: string;
  to: string;
  label: string;
  direction: 'directed' | 'undirected';
  reason: string;
  score: number;
}

export interface SummarizeResult {
  summary: string;
  provider: 'ai' | 'local';
}

export interface AiFeatureConfig {
  apiKey?: string;
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Build a ChatClient, or null when no key is configured. */
function clientOrNull(cfg: AiFeatureConfig): ChatClient | null {
  if (!cfg.apiKey) return null;
  return new ChatClient({
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    temperature: 0.2,
    json: true,
    timeoutMs: cfg.timeoutMs,
    fetchImpl: cfg.fetchImpl,
  });
}

function normalizeTag(t: string): string {
  return t
    .trim()
    .replace(/^#/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, 40);
}

// ---------------------------------------------------------------------------
// 1. Auto-tagging
// ---------------------------------------------------------------------------

export async function autoTag(
  cfg: AiFeatureConfig,
  node: { title?: string; description?: string; tags?: string[] },
  existingTags: string[],
): Promise<AutoTagResult> {
  const client = clientOrNull(cfg);

  // Deterministic fallback: reuse the node's existing tags plus up to 3
  // capitalized keywords pulled from its title/description.
  if (!client) {
    const text = `${node.title ?? ''} ${node.description ?? ''}`;
    const words = text
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length >= 4)
      .filter((w) => STOP.has(w) === false);
    const freq = new Map<string, number>();
    for (const w of words) freq.set(w, (freq.get(w) ?? 0) + 1);
    const top = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([w]) => normalizeTag(w));
    return { tags: dedupe([...(existingTags ?? []), ...top]).slice(0, 6), provider: 'local' };
  }

  try {
    const out = await client.chatJSON<{ tags?: unknown }>(
      [
        {
          role: 'system',
          content:
            'You tag knowledge-graph nodes with concise, lowercase, hyphenated tags (max 6, each <= 40 chars). ' +
            'Return ONLY a JSON object: {"tags":["..."],"existing":["..."]} where "existing" lists provided tags you kept and "tags" is the full final tag set.',
        },
        {
          role: 'user',
          content: `Title: ${node.title ?? ''}\nDescription: ${node.description ?? ''}\nExisting tags: ${JSON.stringify(existingTags ?? [])}`,
        },
      ],
      { maxTokens: 160 },
    );
    const list = Array.isArray(out?.tags) ? out.tags.filter((t): t is string => typeof t === 'string').map(normalizeTag) : [];
    return { tags: dedupe(list).slice(0, 6), provider: 'ai' };
  } catch {
    return { tags: (existingTags ?? []).slice(0, 6), provider: 'local' };
  }
}

// ---------------------------------------------------------------------------
// 2. Duplicate detection
// ---------------------------------------------------------------------------

export async function findDuplicates(
  cfg: AiFeatureConfig,
  graph: GraphData,
): Promise<DuplicateCluster[]> {
  const client = clientOrNull(cfg);

  // Deterministic fallback: exact-normalized title matches.
  if (!client) {
    const byTitle = new Map<string, string[]>();
    for (const n of graph.nodes) {
      const key = (n.title || '').toLowerCase().trim();
      if (key) {
        const arr = byTitle.get(key) ?? [];
        arr.push(n.id);
        byTitle.set(key, arr);
      }
    }
    const clusters: DuplicateCluster[] = [];
    for (const [, ids] of byTitle) {
      if (ids.length > 1) clusters.push({ nodeIds: ids, reason: 'Identical titles' });
    }
    return clusters;
  }

  try {
    const out = await client.chatJSON<{ clusters?: unknown }>(
      [
        {
          role: 'system',
          content:
            'Detect likely duplicate knowledge-graph nodes (same concept, near-identical title/description/tags). ' +
            'Return ONLY a JSON object {"clusters":[...]} where each cluster is {"nodeIds":["<id>",...],"reason":"<why>"}. ' +
            'Only include clusters of 2+ nodes; if none, return an empty array.',
        },
        { role: 'user', content: `NODES: ${JSON.stringify(graph.nodes.map((n) => ({ id: n.id, title: n.title, description: n.description.slice(0, 120), tags: n.tags })))}` },
      ],
      { maxTokens: 600 },
    );
    const clusters = Array.isArray(out?.clusters) ? out.clusters : [];
    const result: DuplicateCluster[] = [];
    for (const c of clusters) {
      if (!c || typeof c !== 'object') continue;
      const cc = c as { nodeIds?: unknown; reason?: unknown };
      const ids = Array.isArray(cc.nodeIds) ? cc.nodeIds.filter((v): v is string => typeof v === 'string') : [];
      const valid = ids.filter((id) => graph.nodes.some((n) => n.id === id));
      if (valid.length < 2) continue;
      result.push({ nodeIds: valid, reason: String(cc.reason ?? 'likely duplicates') });
    }
    return result;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 3. Relationship suggestions
// ---------------------------------------------------------------------------

export async function suggestRelationships(
  cfg: AiFeatureConfig,
  graph: GraphData,
  limit = 5,
): Promise<RelationshipSuggestion[]> {
  const client = clientOrNull(cfg);

  const existing = new Set(graph.edges.map((e) => `${e.from}|${e.to}`));
  const candidatePairs = possiblePairs(graph, existing);

  // Deterministic fallback: shared-tag pairs, capped.
  if (!client) {
    const out: RelationshipSuggestion[] = [];
    for (const [a, b] of candidatePairs) {
      const sharedTags = intersection(a.tags, b.tags);
      const sharedWords = sharedKeywords(a, b);
      const signals = sharedTags.length + sharedWords.length;
      if (signals === 0) continue;
      out.push({
        from: a.id,
        to: b.id,
        label: 'related',
        direction: sharedTags.length > 0 ? 'undirected' : 'directed',
        reason: [
          sharedTags.length > 0 ? `shares ${sharedTags.length} tag${sharedTags.length === 1 ? '' : 's'}: ${sharedTags.join(', ')}` : '',
          sharedWords.length > 0 ? `shares ${sharedWords.length} keyword${sharedWords.length === 1 ? '' : 's'}: ${sharedWords.join(', ')}` : '',
        ].filter(Boolean).join('; '),
        score: clamp01(0.2 + 0.12 * sharedTags.length + 0.08 * sharedWords.length),
      });
    }
    return out.sort((x, y) => y.score - x.score).slice(0, limit);
  }

  try {
    const out = await client.chatJSON<{ edges?: unknown }>(
      [
        {
          role: 'system',
          content:
            `You suggest meaningful, NON-obvious relationships between knowledge-graph nodes to fill gaps in a knowledge map. ` +
            `An edge {"from":"<id>","to":"<id>","label":"<verb or phrase>","direction":"directed|undirected","reason":"<short why>"} ` +
            `should connect concepts that are semantically related but not already connected. ` +
            `Return ONLY a JSON object {"edges":[...]} with at most ${limit} suggestions. Skip already-existing pairs.`,
        },
        { role: 'user', content: `EXISTING EDGES: ${JSON.stringify(graph.edges.map((e) => ({ from: e.from, to: e.to })))}\nNODES: ${JSON.stringify(graph.nodes.map((n) => ({ id: n.id, title: n.title, description: n.description.slice(0, 120), tags: n.tags })))}` },
      ],
      { maxTokens: 600 },
    );
    const edges = Array.isArray(out?.edges) ? out.edges : [];
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const res: RelationshipSuggestion[] = [];
    for (const e of edges) {
      if (!e || typeof e !== 'object') continue;
      const ee = e as { from?: unknown; to?: unknown; label?: unknown; direction?: unknown; reason?: unknown; score?: unknown };
      const from = String(ee.from ?? '');
      const to = String(ee.to ?? '');
      if (!byId.has(from) || !byId.has(to) || from === to || existing.has(`${from}|${to}`)) continue;
      const score = Number(ee.score);
      res.push({
        from,
        to,
        label: String(ee.label ?? 'related'),
        direction: ee.direction === 'directed' ? 'directed' : 'directed',
        reason: String(ee.reason ?? 'suggested relationship'),
        score: Number.isFinite(score) ? clamp01(score) : 0.5,
      });
    }
    return res.slice(0, limit);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 4. Summarization
// ---------------------------------------------------------------------------

export async function summarizeGraph(
  cfg: AiFeatureConfig,
  graph: GraphData,
  opts?: { nodeId?: string },
): Promise<SummarizeResult> {
  const client = clientOrNull(cfg);

  const target: GraphNode | undefined = opts?.nodeId ? graph.nodes.find((n) => n.id === opts.nodeId) : undefined;
  const scope = target ? `the node "${target.title}" and its neighbourhood` : 'the whole graph';

  // Deterministic fallback: a concise statistical summary.
  if (!client) {
    if (target) {
      const connected = graph.edges
        .filter((e) => e.from === target.id || e.to === target.id)
        .map((e) => {
          const other = e.from === target.id ? e.to : e.from;
          const n = graph.nodes.find((x) => x.id === other);
          return n?.title ?? other;
        });
      return {
        summary: `${target.title} (${connected.length} direct connection${connected.length === 1 ? '' : 's'}: ${connected.slice(0, 8).join(', ') || 'none'}).`,
        provider: 'local',
      };
    }
    return {
      summary: `${graph.nodes.length} nodes, ${graph.edges.length} edges, ${graph.groups.length} groups. Top tags: ${topTags(graph).slice(0, 6).join(', ') || 'none'}.`,
      provider: 'local',
    };
  }

  try {
    const content = await client.chat(
      [
        {
          role: 'system',
          content:
            `You are a concise technical summarizer for a knowledge graph. Write 2-4 sentences summarizing ${scope}: main themes, how the pieces connect, and notable gaps. Do not mention that you are an AI.`,
        },
        { role: 'user', content: JSON.stringify({ nodes: graph.nodes.slice(0, 400).map((n) => ({ id: n.id, title: n.title, tags: n.tags })), edges: graph.edges.slice(0, 1000).map((e) => ({ from: e.from, to: e.to, label: e.label })), targetId: opts?.nodeId }) },
      ],
      { json: false, maxTokens: 300 },
    );
    return { summary: content.trim(), provider: 'ai' };
  } catch {
    return {
      summary: `${graph.nodes.length} nodes, ${graph.edges.length} edges. ${target ? `Focus: ${target.title}.` : ''}`,
      provider: 'local',
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function possiblePairs(graph: GraphData, existing: Set<string>): Array<[GraphNode, GraphNode]> {
  const pairs: Array<[GraphNode, GraphNode]> = [];
  const nodes = graph.nodes;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (a.id === b.id) continue;
      if (existing.has(`${a.id}|${b.id}`) || existing.has(`${b.id}|${a.id}`)) continue;
      pairs.push([a, b]);
    }
  }
  return pairs;
}

function intersection(a: string[], b: string[]): string[] {
  const bs = new Set(b.map((x) => x.toLowerCase()));
  return a.filter((x) => bs.has(x.toLowerCase()));
}

function sharedKeywords(a: GraphNode, b: GraphNode): string[] {
  const stop = new Set(['with', 'that', 'this', 'from', 'have', 'your', 'about', 'into', 'over', 'after', 'under', 'again', 'their', 'there', 'these', 'those', 'would', 'could', 'should', 'where', 'while', 'which', 'what', 'when', 'then', 'them', 'they', 'were', 'will', 'been', 'being', 'does', 'doing', 'just', 'know', 'more', 'most', 'much', 'some', 'such', 'only', 'than', 'also', 'can', 'get']);
  const tokenize = (text: string) => text.toLowerCase().split(/\W+/).filter((w) => w.length > 3 && !stop.has(w));
  const aw = new Set(tokenize(`${a.title} ${a.description}`));
  const bw = new Set(tokenize(`${b.title} ${b.description}`));
  return Array.from(aw).filter((w) => bw.has(w)).slice(0, 4);
}

function topTags(graph: GraphData): string[] {
  const freq = new Map<string, number>();
  for (const n of graph.nodes) for (const t of n.tags) freq.set(t, (freq.get(t) ?? 0) + 1);
  return Array.from(freq.entries()).sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

function dedupe(arr: string[]): string[] {
  return Array.from(new Set(arr));
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

// Common English stopwords for the deterministic tag/keyword fallback.
const STOP = new Set([
  'with', 'that', 'this', 'from', 'have', 'your', 'about', 'into', 'over',
  'after', 'under', 'again', 'their', 'there', 'these', 'those', 'would',
  'could', 'should', 'where', 'while', 'which', 'what', 'when', 'then',
  'them', 'they', 'were', 'will', 'been', 'being', 'does', 'doing', 'just',
  'know', 'more', 'most', 'much', 'some', 'such', 'only', 'than', 'then',
  'also', 'can', 'get',
]);

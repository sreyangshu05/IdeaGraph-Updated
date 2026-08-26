/**
 * Deterministic local suggestion engine.
 *
 * Produces related-node suggestions using transparent string/tag heuristics.
 * This is NOT marketed as LLM intelligence: it is a readable, testable,
 * offline fallback that always works. Optional LLM providers layer on top
 * of the same SuggestionProvider interface.
 */

import { GraphData, GraphNode, SuggestRequest } from '../types';

export interface Suggestion {
  node: GraphNode;
  reason: string;
  score: number;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : inter / union;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2);
}

export function deterministicSuggest(input: SuggestRequest, graph: GraphData, limit: number): Suggestion[] {
  const target: GraphNode | undefined =
    (input.nodeId && graph.nodes.find((n) => n.id === input.nodeId)) || undefined;

  const baseTitle = (input.title ?? target?.title ?? '').toLowerCase();
  const baseDesc = (input.description ?? target?.description ?? '').toLowerCase();
  const baseText = `${baseTitle} ${baseDesc}`;
  const baseTags = new Set((input.tags ?? target?.tags ?? []).map((t) => t.toLowerCase()));
  const baseWords = new Set(tokenize(baseText));
  const edgeNeighbors = new Set<string>();

  // Nodes directly connected to the target are strong candidates.
  if (target) {
    for (const e of graph.edges) {
      if (e.from === target.id) edgeNeighbors.add(e.to);
      if (e.to === target.id) edgeNeighbors.add(e.from);
    }
  }

  const scored: Suggestion[] = [];

  for (const node of graph.nodes) {
    if (target && node.id === target.id) continue;
    let score = 0;
    const reasons: string[] = [];

    const nodeWords = new Set(tokenize(`${node.title} ${node.description}`));
    const overlap = [...baseWords].filter((w) => nodeWords.has(w)).length;
    if (overlap > 0) {
      const wordScore = overlap / Math.max(1, baseWords.size);
      score += wordScore * 0.5;
      reasons.push(`shares ${overlap} keyword${overlap === 1 ? '' : 's'}`);
    }

    const tagScore = jaccard(baseTags, new Set(node.tags.map((t) => t.toLowerCase())));
    if (tagScore > 0) {
      score += tagScore * 0.7;
      reasons.push('shares tags');
    }

    if (target && edgeNeighbors.has(node.id)) {
      score += 0.4;
      reasons.push('directly connected');
    }

    const titleMatch =
      baseTitle && node.title.toLowerCase().includes(baseTitle) ? 0.2 : 0;
    if (titleMatch) {
      score += titleMatch;
      reasons.push('title match');
    }

    if (score > 0) {
      scored.push({ node, score, reason: reasons.join(', ') });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || b.node.createdAt - a.node.createdAt)
    .slice(0, Math.max(1, limit));
}

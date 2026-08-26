/**
 * Client-side graph state (zustand). Holds the current graph's nodes, edges,
 * groups and selection, and provides non-mutating action helpers that update
 * derived state (selected edge when a node is removed, etc.).
 *
 * Mutations on the server go through the REST/realtime layers; this store is
 * the single source of truth for what the canvas and inspectors render.
 */

import { create } from 'zustand';
import { GraphEdge, GraphNode, GraphGroup } from '../types';

interface GraphState {
  graphId: string | null;
  loaded: boolean;
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: GraphGroup[];

  // Selection (multi-select supported)
  selectedNodeIds: string[];
  selectedEdgeIds: string[];

  // ui
  search: string;
  activeTags: string[];
  lastUpdatedAt: number | null;

  // actions
  load: (graphId: string, payload: { nodes: GraphNode[]; edges: GraphEdge[]; groups: GraphGroup[] }) => void;
  setGraphId: (graphId: string | null) => void;
  upsertNode: (node: GraphNode) => void;
  removeNode: (id: string) => void;
  upsertEdge: (edge: GraphEdge) => void;
  removeEdge: (id: string) => void;
  upsertGroup: (group: GraphGroup) => void;
  removeGroup: (id: string) => void;
  clearSelection: () => void;
  selectNode: (id: string, additive?: boolean) => void;
  selectEdge: (id: string, additive?: boolean) => void;
  setSearch: (q: string) => void;
  setActiveTags: (tags: string[]) => void;
  touch: () => void;
}

export const useGraphStore = create<GraphState>((set) => ({
  graphId: null,
  loaded: false,
  nodes: [],
  edges: [],
  groups: [],
  selectedNodeIds: [],
  selectedEdgeIds: [],
  search: '',
  activeTags: [],
  lastUpdatedAt: null,

  load: (graphId, payload) =>
    set({
      graphId,
      loaded: true,
      nodes: payload.nodes,
      edges: payload.edges,
      groups: payload.groups,
      selectedNodeIds: [],
      selectedEdgeIds: [],
      lastUpdatedAt: Date.now(),
    }),

  setGraphId: (graphId) => set({ graphId }),

  upsertNode: (node) =>
    set((s) => {
      const exists = s.nodes.some((n) => n.id === node.id);
      return {
        nodes: exists ? s.nodes.map((n) => (n.id === node.id ? node : n)) : [...s.nodes, node],
        lastUpdatedAt: Date.now(),
      };
    }),

  removeNode: (id) =>
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== id),
      // cascade: drop edges incident to the node, drop it from groups and selection
      edges: s.edges.filter((e) => e.from !== id && e.to !== id),
      groups: s.groups.map((g) => ({ ...g, nodeIds: g.nodeIds.filter((nid) => nid !== id) })),
      selectedNodeIds: s.selectedNodeIds.filter((nid) => nid !== id),
      selectedEdgeIds: [],
      lastUpdatedAt: Date.now(),
    })),

  upsertEdge: (edge) =>
    set((s) => {
      const exists = s.edges.some((e) => e.id === edge.id);
      return {
        edges: exists ? s.edges.map((e) => (e.id === edge.id ? edge : e)) : [...s.edges, edge],
        lastUpdatedAt: Date.now(),
      };
    }),

  removeEdge: (id) =>
    set((s) => ({
      edges: s.edges.filter((e) => e.id !== id),
      selectedEdgeIds: s.selectedEdgeIds.filter((eid) => eid !== id),
      lastUpdatedAt: Date.now(),
    })),

  upsertGroup: (group) =>
    set((s) => {
      const exists = s.groups.some((g) => g.id === group.id);
      return {
        groups: exists ? s.groups.map((g) => (g.id === group.id ? group : g)) : [...s.groups, group],
        lastUpdatedAt: Date.now(),
      };
    }),

  removeGroup: (id) =>
    set((s) => ({
      groups: s.groups.filter((g) => g.id !== id),
      lastUpdatedAt: Date.now(),
    })),

  clearSelection: () => set({ selectedNodeIds: [], selectedEdgeIds: [] }),

  selectNode: (id, additive) =>
    set((s) => {
      if (!additive) return { selectedNodeIds: [id], selectedEdgeIds: [] };
      return {
        selectedNodeIds: s.selectedNodeIds.includes(id)
          ? s.selectedNodeIds.filter((nid) => nid !== id)
          : [...s.selectedNodeIds, id],
        selectedEdgeIds: [],
      };
    }),

  selectEdge: (id, additive) =>
    set((s) => {
      if (!additive) return { selectedEdgeIds: [id], selectedNodeIds: [] };
      return {
        selectedEdgeIds: s.selectedEdgeIds.includes(id)
          ? s.selectedEdgeIds.filter((eid) => eid !== id)
          : [...s.selectedEdgeIds, id],
        selectedNodeIds: [],
      };
    }),

  setSearch: (search) => set({ search }),
  setActiveTags: (activeTags) => set({ activeTags }),
  touch: () => set((s) => ({ lastUpdatedAt: Date.now() })),
}));

/** Selectors for derived visibility (search + active tag filter). */
export function isNodeVisible(
  node: GraphNode,
  search: string,
  activeTags: string[],
): boolean {
  const q = search.trim().toLowerCase();
  if (q && !node.title.toLowerCase().includes(q) && !node.tags.some((t) => t.toLowerCase().includes(q))) {
    return false;
  }
  if (activeTags.length && !activeTags.every((t) => node.tags.includes(t))) return false;
  return true;
}

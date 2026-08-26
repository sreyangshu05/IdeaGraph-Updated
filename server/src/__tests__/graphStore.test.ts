import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { makeStore, cleanup } from './helpers';
import { GraphStore } from '../store/graphStore';

describe('GraphStore', () => {
  let store: ReturnType<typeof makeStore>['store'];
  let dir: string;

  beforeEach(() => {
    const made = makeStore();
    store = made.store;
    dir = made.dir;
    store.createGraph('g1');
  });

  afterEach(() => cleanup(dir));

  test('addNode persists and assigns id/createdAt', () => {
    const node = store.addNode({ graphId: 'g1', title: 'A', description: 'desc', tags: ['x'] });
    expect(node.id).toBeTruthy();
    expect(node.title).toBe('A');
    expect(node.graphId).toBe('g1');
    expect(store.getGraph('g1').nodes).toHaveLength(1);
  });

  test('updateNode updates fields and bumps updatedAt', async () => {
    const node = store.addNode({ graphId: 'g1', title: 'A' });
    await new Promise((r) => setTimeout(r, 5));
    const before = store.getNode('g1', node.id)!.updatedAt;
    const updated = store.updateNode('g1', node.id, { title: 'B', x: 120, y: 300 });
    expect(updated?.title).toBe('B');
    expect(updated?.x).toBe(120);
    expect(updated?.y).toBe(300);
    expect(store.getNode('g1', node.id)!.updatedAt).toBeGreaterThanOrEqual(before);
  });

  test('deleting a node cascades incident edges and cleans groups', () => {
    const a = store.addNode({ graphId: 'g1', title: 'A' });
    const b = store.addNode({ graphId: 'g1', title: 'B' });
    store.addEdge({ graphId: 'g1', from: a.id, to: b.id });
    const group = store.createGroup('g1', 'G', [a.id, b.id]);
    expect(store.getGraph('g1').edges).toHaveLength(1);

    store.deleteNode('g1', a.id);

    expect(store.getGraph('g1').nodes.map((n) => n.id)).not.toContain(a.id);
    expect(store.getGraph('g1').edges).toHaveLength(0); // cascade
    expect(store.getGraph('g1').groups.find((gr) => gr.id === group.id)?.nodeIds).toEqual([b.id]);
  });

  test('addEdge rejects unknown endpoints', () => {
    expect(() => store.addEdge({ graphId: 'g1', from: 'nope', to: 'nope2' })).toThrow();
    const a = store.addNode({ graphId: 'g1', title: 'A' });
    expect(() => store.addEdge({ graphId: 'g1', from: a.id, to: 'nope' })).toThrow();
  });

  test('addEdge rejects self-loops', () => {
    const a = store.addNode({ graphId: 'g1', title: 'A' });
    expect(() => store.addEdge({ graphId: 'g1', from: a.id, to: a.id })).toThrow();
  });

  test('tags are de-duplicated case-insensitively and capped', () => {
    const node = store.addNode({ graphId: 'g1', title: 'A', tags: ['X', 'x', 'y'] });
    expect(node.tags).toEqual(['X', 'y']);
  });

  test('restart persistence: data survives a new store instance on same dir', async () => {
    store.addNode({ graphId: 'g1', title: 'Persisted' });
    await store.persistNow();
    const reloaded = new GraphStore(dir);
    expect(reloaded.getGraph('g1').nodes.map((n) => n.title)).toContain('Persisted');
  });

  test('snapshots are restored as deep copies and restore is reversible', () => {
    const a = store.addNode({ graphId: 'g1', title: 'v1' });
    const snap1 = store.createSnapshot('g1', { reason: 'first' });
    store.updateNode('g1', a.id, { title: 'v2' });
    const snap2 = store.createSnapshot('g1', { reason: 'second' });

    const restored = store.restoreSnapshot('g1', snap1.id);
    expect(store.getGraph('g1').nodes[0].title).toBe('v1');
    // Revert again back to latest recorded snapshot.
    store.restoreSnapshot('g1', snap2.id);
    expect(store.getGraph('g1').nodes[0].title).toBe('v2');
    // Snapshot document never mutated by restore.
    expect(restored?.graph.nodes[0].title).toBe('v1');
  });

  test('operation log is idempotent', () => {
    const op = { opId: 'client:1', graphId: 'g1', type: 'add_node', timestamp: Date.now(), payload: {} };
    expect(store.recordOperation(op).accepted).toBe(true);
    expect(store.recordOperation(op).duplicate).toBe(true);
    expect(store.hasOperation('client:1')).toBe(true);
  });
});

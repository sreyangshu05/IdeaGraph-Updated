import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import request from 'supertest';
import { makeStore, makeApp, tokenFor, cleanup } from './helpers';
import type { GraphStore } from '../store/graphStore';
import type { Express } from 'express';
import { applyOperation } from '../realtime/operations';

describe('Groups', () => {
  let store: GraphStore;
  let dir: string;
  let app: Express;
  const editor = () => tokenFor(store, 'e', 'editor');
  const viewer = () => tokenFor(store, 'v', 'viewer');

  beforeEach(() => {
    const made = makeStore();
    store = made.store;
    dir = made.dir;
    store.createGraph('default');
    app = makeApp(store);
  });

  afterEach(() => cleanup(dir));

  async function seedTwoNodes(): Promise<{ a: string; b: string }> {
    const na = await request(app)
      .post('/api/graphs/default/nodes').set('Authorization', `Bearer ${editor()}`).send({ title: 'A' });
    const nb = await request(app)
      .post('/api/graphs/default/nodes').set('Authorization', `Bearer ${editor()}`).send({ title: 'B' });
    return { a: na.body.node.id, b: nb.body.node.id };
  }

  test('store createGroup / updateGroup / deleteGroup operate correctly', async () => {
    const a = store.createGraph('g1');
    void a;
    const g = store.createGroup('g1', '  My Group  ');
    expect(g.title).toBe('My Group'); // coerceTitle trims + defaults
    expect(g.nodeIds).toEqual([]);

    const updated = store.updateGroup('g1', g.id, { title: 'Renamed', nodeIds: ['nope', 'n1'] });
    expect(updated).not.toBeNull();
    expect(updated!.title).toBe('Renamed');
    // nodeIds referencing nonexistent nodes are filtered out.
    expect(updated!.nodeIds).toEqual([]);

    // Missing group -> null.
    expect(store.updateGroup('g1', 'missing', { title: 'x' })).toBeNull();
    expect(store.deleteGroup('g1', 'missing')).toBe(false);
    expect(store.deleteGroup('g1', g.id)).toBe(true);
    expect(store.getGraph('g1').groups.length).toBe(0);
  });

  test('REST: create, update (rename + membership), and delete a group', async () => {
    const { a, b } = await seedTwoNodes();
    const created = await request(app)
      .post('/api/graphs/default/groups').set('Authorization', `Bearer ${editor()}`).send({ title: 'Core' });
    expect(created.status).toBe(201);
    const gid = created.body.group.id;
    expect(created.body.group.nodeIds).toEqual([]);

    const renamed = await request(app)
      .patch(`/api/graphs/default/groups/${gid}`).set('Authorization', `Bearer ${editor()}`).send({ title: 'Core Team' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.group.title).toBe('Core Team');

    const assigned = await request(app)
      .patch(`/api/graphs/default/groups/${gid}`).set('Authorization', `Bearer ${editor()}`).send({ nodeIds: [a, b] });
    expect(assigned.status).toBe(200);
    expect(assigned.body.group.nodeIds.sort()).toEqual([a, b].sort());
    expect(store.getGraph('default').groups[0].nodeIds.length).toBe(2);

    const deleted = await request(app)
      .delete(`/api/graphs/default/groups/${gid}`).set('Authorization', `Bearer ${editor()}`);
    expect(deleted.status).toBe(200);
    expect(store.getGraph('default').groups.length).toBe(0);
  });

  test('REST: group mutations require editor role; viewer and anon are rejected', async () => {
    const created = await request(app)
      .post('/api/graphs/default/groups').set('Authorization', `Bearer ${editor()}`).send({ title: 'G' });
    const gid = created.body.group.id;

    const anon = await request(app).post('/api/graphs/default/groups').send({ title: 'x' });
    expect(anon.status).toBe(401);
    const vCreate = await request(app).post('/api/graphs/default/groups').set('Authorization', `Bearer ${viewer()}`).send({ title: 'x' });
    expect(vCreate.status).toBe(403);
    const vPatch = await request(app).patch(`/api/graphs/default/groups/${gid}`).set('Authorization', `Bearer ${viewer()}`).send({ title: 'x' });
    expect(vPatch.status).toBe(403);
    const vDelete = await request(app).delete(`/api/graphs/default/groups/${gid}`).set('Authorization', `Bearer ${viewer()}`);
    expect(vDelete.status).toBe(403);
  });

  test('REST: update requires a payload and 404s for a missing group', async () => {
    const empty = await request(app)
      .patch('/api/graphs/default/groups/missing').set('Authorization', `Bearer ${editor()}`).send({});
    expect(empty.status).toBe(400);

    const missing = await request(app)
      .patch('/api/graphs/default/groups/missing').set('Authorization', `Bearer ${editor()}`).send({ title: 'x' });
    expect(missing.status).toBe(404);

    const del = await request(app)
      .delete('/api/graphs/default/groups/missing').set('Authorization', `Bearer ${editor()}`);
    expect(del.status).toBe(404);
  });

  test('realtime: update_group and delete_group ops apply via the operation log', async () => {
    const g = store.createGroup('default', 'G');
    const node = store.addNode({ graphId: 'default', title: 'N' });

    applyOperation(store, {
      opId: 'op1',
      graphId: 'default',
      type: 'update_group',
      timestamp: Date.now(),
      payload: { id: g.id, updates: { title: 'Updated', nodeIds: [node.id] } },
    });
    const updated = store.getGraph('default').groups.find((x) => x.id === g.id)!;
    expect(updated.title).toBe('Updated');
    expect(updated.nodeIds).toEqual([node.id]);

    // Unknown group id -> throws (rejected, no silent success).
    expect(() =>
      applyOperation(store, {
        opId: 'op2',
        graphId: 'default',
        type: 'delete_group',
        timestamp: Date.now(),
        payload: { id: 'missing' },
      }),
    ).toThrow();

    applyOperation(store, {
      opId: 'op3',
      graphId: 'default',
      type: 'delete_group',
      timestamp: Date.now(),
      payload: { id: g.id },
    });
    expect(store.getGraph('default').groups.length).toBe(0);
  });
});

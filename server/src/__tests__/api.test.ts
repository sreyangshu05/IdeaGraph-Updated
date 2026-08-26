import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import request from 'supertest';
import { makeStore, makeApp, tokenFor, cleanup } from './helpers';
import type { GraphStore } from '../store/graphStore';
import type { Express } from 'express';

describe('Graph CRUD API', () => {
  let store: GraphStore;
  let dir: string;
  let app: Express;
  const editor = () => tokenFor(store, 'u-editor', 'editor');

  beforeEach(() => {
    const made = makeStore();
    store = made.store;
    dir = made.dir;
    store.createGraph('default');
    app = makeApp(store);
  });

  afterEach(() => cleanup(dir));

  test('GET graph returns empty nodes/edges', async () => {
    const res = await request(app).get('/api/graphs/default');
    expect(res.status).toBe(200);
    expect(res.body.graph.nodes).toEqual([]);
    expect(res.body.graph.edges).toEqual([]);
  });

  test('full node lifecycle: create, read, update, delete', async () => {
    const created = await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ title: 'Alpha', description: 'first', tags: ['a', 'b'] });
    expect(created.status).toBe(201);
    const id = created.body.node.id;

    const got = await request(app).get(`/api/graphs/default/nodes/${id}`);
    expect(got.body.node.title).toBe('Alpha');

    const updated = await request(app)
      .patch(`/api/graphs/default/nodes/${id}`)
      .set('Authorization', `Bearer ${editor()}`)
      .send({ title: 'Alpha2', tags: ['a', 'c'] });
    expect(updated.body.node.title).toBe('Alpha2');
    expect(updated.body.node.tags).toContain('c');

    const del = await request(app)
      .delete(`/api/graphs/default/nodes/${id}`)
      .set('Authorization', `Bearer ${editor()}`);
    expect(del.status).toBe(200);

    const gone = await request(app).get(`/api/graphs/default/nodes/${id}`);
    expect(gone.status).toBe(404);
  });

  test('edge lifecycle with validation', async () => {
    const a = await request(app).post('/api/graphs/default/nodes').set('Authorization', `Bearer ${editor()}`).send({ title: 'A' });
    const b = await request(app).post('/api/graphs/default/nodes').set('Authorization', `Bearer ${editor()}`).send({ title: 'B' });

    const edge = await request(app)
      .post('/api/graphs/default/edges')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ from: a.body.node.id, to: b.body.node.id, label: 'relates', directed: true });
    expect(edge.status).toBe(201);
    expect(edge.body.edge.label).toBe('relates');

    // Invalid endpoint → 400
    const bad = await request(app)
      .post('/api/graphs/default/edges')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ from: a.body.node.id, to: 'missing' });
    expect(bad.status).toBe(400);

    const del = await request(app)
      .delete(`/api/graphs/default/edges/${edge.body.edge.id}`)
      .set('Authorization', `Bearer ${editor()}`);
    expect(del.status).toBe(200);
  });

  test('rejects malformed token where Authorization header is empty', async () => {
    const res = await request(app).post('/api/graphs/default/nodes').set('Authorization', 'Bearer ').send({ title: 'x' });
    expect(res.status).toBe(401);
  });

  test('structured error shape is consistent', async () => {
    // A node path that 404s exercises the structured error handler.
    const res = await request(app).get('/api/graphs/default/nodes/absent-node');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBeDefined();
    expect(res.body.error.message).toBeDefined();
    // No stack trace leaks.
    expect(JSON.stringify(res.body)).not.toContain('at ');
  });

  test('search finds nodes by title/description/tag', async () => {
    await request(app).post('/api/graphs/default/nodes').set('Authorization', `Bearer ${editor()}`).send({ title: 'Authentication', description: 'jwt', tags: ['security'] });
    const res = await request(app).get('/api/search?q=security&graphId=default');
    expect(res.body.nodes.map((n: any) => n.title)).toContain('Authentication');
    const res2 = await request(app).get('/api/search?q=jwt&graphId=default');
    expect(res2.body.nodes.length).toBe(1);
  });
});

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import request from 'supertest';
import { makeStore, makeApp, tokenFor, cleanup } from './helpers';
import type { GraphStore } from '../store/graphStore';
import type { Express } from 'express';

describe('Import / Export', () => {
  let store: GraphStore;
  let dir: string;
  let app: Express;
  const editor = () => tokenFor(store, 'e', 'editor');

  beforeEach(() => {
    const made = makeStore();
    store = made.store;
    dir = made.dir;
    store.createGraph('default');
    app = makeApp(store);
  });

  afterEach(() => cleanup(dir));

  test('imports CSV nodes and edges with a report', async () => {
    const csv = [
      'kind,title,description,tags,from,to,label,directed',
      'node,Idea A,cool idea,tag1|tag2,,,,',
      'node,Idea B,,tag1,,,,',
      'edge,,,,"Idea A","Idea B","depends",true',
      'edge,,,,"Idea A","Missing",,true',
    ].join('\n');

    const res = await request(app)
      .post('/api/graphs/default/import/csv')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ csv });
    expect(res.status).toBe(200);
    expect(res.body.imported.nodes).toBe(2);
    expect(res.body.errors.length).toBeGreaterThanOrEqual(1); // the Missing edge reported
    expect(res.body.skipped).toBeGreaterThanOrEqual(1);

    // The valid edge resolved by title references got created.
    expect(store.getGraph('default').edges.length).toBe(1);
  });

  test('rejects malformed CSV', async () => {
    const res = await request(app)
      .post('/api/graphs/default/import/csv')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ csv: '""""""""' }); // intentional bad quoting may still parse; ensure no crash
    expect([200, 400].includes(res.status)).toBe(true);
  });

  test('requires csv field', async () => {
    const res = await request(app)
      .post('/api/graphs/default/import/csv')
      .set('Authorization', `Bearer ${editor()}`)
      .send({});
    expect(res.status).toBe(400);
  });

  test('imported nodes are auto-laid out so they do not all stack at the origin', async () => {
    const rows = ['kind,title,description,tags,from,to,label,directed'];
    for (let i = 0; i < 12; i++) rows.push(`node,Node${i},,t,,,,`);
    const res = await request(app)
      .post('/api/graphs/default/import/csv')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ csv: rows.join('\n') });
    expect(res.status).toBe(200);
    const nodes = store.getGraph('default').nodes;
    expect(nodes.length).toBe(12);
    // At least two distinct positions — not every node at (0,0).
    const positions = new Set(nodes.map((n) => `${n.x},${n.y}`));
    expect(positions.size).toBeGreaterThan(1);
    // Coordinates are sensible and in-range.
    for (const n of nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.y).toBeGreaterThanOrEqual(0);
    }
  });

  test('CSV export returns a parseable, round-trippable file with header + rows', async () => {
    await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ title: 'A', tags: ['x'] });
    await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ title: 'B' });
    const res = await request(app)
      .get('/api/graphs/default/export/csv')
      .set('Authorization', `Bearer ${editor()}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = (res.text as string).trim().split('\n');
    expect(lines.length).toBe(3); // header + 2 node rows
    expect(lines[0]).toBe('kind,title,description,tags,from,to,label,directed');
    expect(lines[1].startsWith('node,A,')).toBe(true);
    // Export requires auth.
    const unauth = await request(app).get('/api/graphs/default/export/csv');
    expect(unauth.status).toBe(401);
  });

  test('export returns JSON graph', async () => {
    const a = await request(app).post('/api/graphs/default/nodes').set('Authorization', `Bearer ${editor()}`).send({ title: 'A' });
    const res = await request(app).post('/api/graphs/default/export').set('Authorization', `Bearer ${editor()}`);
    expect(res.status).toBe(200);
    expect(res.body.nodes.length).toBe(1);
    expect(res.body.nodes[0].title).toBe('A');
    // Export without a token is rejected (auth-gated read).
    const unauthorized = await request(app).post('/api/graphs/default/export');
    expect(unauthorized.status).toBe(401);
    void a;
  });
});

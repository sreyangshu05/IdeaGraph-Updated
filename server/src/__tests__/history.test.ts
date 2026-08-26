import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import request from 'supertest';
import { makeStore, makeApp, tokenFor, cleanup } from './helpers';
import type { GraphStore } from '../store/graphStore';
import type { Express } from 'express';

describe('History / snapshots API', () => {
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

  test('creates a snapshot and restores it', async () => {
    const a = await request(app)
      .post('/api/graphs/default/nodes')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ title: 'v1' });
    const nodeId = a.body.node.id;

    const snap = await request(app)
      .post('/api/graphs/default/snapshots')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ reason: 'checkpoint' });
    expect(snap.status).toBe(201);
    const snapId = snap.body.snapshot.id;

    // Mutate past the snapshot.
    await request(app)
      .patch(`/api/graphs/default/nodes/${nodeId}`)
      .set('Authorization', `Bearer ${editor()}`)
      .send({ title: 'v2' });

    // Restore to the earlier snapshot.
    const restored = await request(app)
      .post('/api/graphs/default/history/restore')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ snapshotId: snapId });
    expect(restored.status).toBe(200);
    expect(store.getGraph('default').nodes.find((n) => n.id === nodeId)?.title).toBe('v1');

    // History lists snapshots newest-first.
    const list = await request(app).get('/api/graphs/default/history');
    expect(list.body.snapshots.length).toBeGreaterThanOrEqual(2); // created + auto-backup on restore
  });

  test('restore of unknown snapshot returns 404', async () => {
    const res = await request(app)
      .post('/api/graphs/default/history/restore')
      .set('Authorization', `Bearer ${editor()}`)
      .send({ snapshotId: 'nope' });
    expect(res.status).toBe(404);
  });
});

/**
 * Integration: REST snapshot restore must propagate to connected realtime
 * clients. The production bootstrap wires `setRealtimeBroadcastToGraph` so a
 * restore (a REST-only mutation that bypasses the op log) pushes the
 * authoritative `graph:load` snapshot to every client in the graph's room.
 * This test reproduces that wiring and asserts a peer converges.
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import http from 'http';
import express from 'express';
import request from 'supertest';
import { io as Client, Socket } from 'socket.io-client';
import { GraphStore } from '../store/graphStore';
import { createApi, setRealtimeBroadcastToGraph } from '../routes';
import { setupRealtime } from '../realtime';
import { setAuthStore, signToken } from '../auth';
import { makeStore, ensureTestSecret, cleanup } from './helpers';

interface Harness {
  server: http.Server;
  io: ReturnType<typeof setupRealtime>;
  store: GraphStore;
  dir: string;
  url: string;
  app: ReturnType<typeof express>;
}

async function start(): Promise<Harness> {
  ensureTestSecret();
  const made = makeStore();
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', createApi(made.store));
  const server = http.createServer(app);
  const io = setupRealtime(server, made.store);
  // Mirror the production wiring in server/src/index.ts.
  setRealtimeBroadcastToGraph((graphId: string) => {
    io.to(`graph:${graphId}`).emit('graph:load', { graphId, graph: made.store.getGraph(graphId) });
  });
  await new Promise<void>((resolve) => server.listen(resolve));
  const port = (server.address() as any).port;
  return { server, io, store: made.store, dir: made.dir, url: `http://localhost:${port}`, app };
}

function connect(h: Harness, token: string, graphId = 'default'): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = Client(h.url, { auth: { token }, transports: ['websocket'] });
    sock.on('connect', () => { sock.emit('join_graph', graphId); setTimeout(() => resolve(sock), 40); });
    sock.on('connect_error', reject);
  });
}

function waitFor<T>(sock: Socket, event: string, timeout = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { sock.off(event); reject(new Error(`timeout ${event}`)); }, timeout);
    sock.once(event, (data: T) => { clearTimeout(timer); resolve(data); });
  });
}

describe('REST restore propagates to realtime peers', () => {
  let h: Harness;
  let tokens: { editor: string };
  let sockets: Socket[] = [];

  beforeEach(async () => {
    h = await start();
    setAuthStore(h.store); // live-role resolution points at the harness store
    h.store.createGraph('default');
    const user = await h.store.createUser({
      email: 'editor@test.com',
      passwordHash: 'hash',
      passwordSalt: 'salt',
      role: 'editor',
    });
    tokens = { editor: signToken(user.id, user.role) };
  });

  afterEach(() => {
    for (const s of sockets) s.close();
    sockets = [];
    try { h.io.close(); h.server.close(); } catch { /* already closed */ }
    cleanup(h.dir);
  });

  test('a peer receives the authoritative snapshot after a REST restore', async () => {
    // Peer joins the room.
    const peer = await connect(h, tokens.editor, 'default');
    sockets.push(peer);

    // Create two nodes via REST.
    const n1 = await request(h.app).post('/api/graphs/default/nodes').set('Authorization', `Bearer ${tokens.editor}`).send({ title: 'V1' });
    const n2 = await request(h.app).post('/api/graphs/default/nodes').set('Authorization', `Bearer ${tokens.editor}`).send({ title: 'V2' });
    expect(n1.status).toBe(201);

    // Snapshot at V1+V2 state.
    const snap = await request(h.app).post('/api/graphs/default/snapshots').set('Authorization', `Bearer ${tokens.editor}`).send({ reason: 'checkpoint' });
    expect(snap.status).toBe(201);

    // Mutate the graph past the snapshot (V3).
    await request(h.app).patch(`/api/graphs/default/nodes/${n1.body.node.id}`).set('Authorization', `Bearer ${tokens.editor}`).send({ title: 'V3' });

    // Peer should currently see V3 via the broadcast graph:load on join.
    // Now restore to the older snapshot.
    const loadPromise = waitFor<any>(peer, 'graph:load');
    const restore = await request(h.app).post('/api/graphs/default/history/restore').set('Authorization', `Bearer ${tokens.editor}`).send({ snapshotId: snap.body.snapshot.id });
    expect(restore.status).toBe(200);

    // The peer must receive the broadcast graph:load reflecting the restored state.
    const loaded = await loadPromise;
    const restoredNode = loaded.graph.nodes.find((n: any) => n.id === n1.body.node.id);
    expect(restoredNode.title).toBe('V1'); // restored, not V3
    // Snapshot had exactly the 2 nodes, no extras from restore.
    expect(loaded.graph.nodes.length).toBe(2);
  });
});

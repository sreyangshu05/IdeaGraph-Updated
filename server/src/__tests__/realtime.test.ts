import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import http from 'http';
import express from 'express';
import { io as Client, Socket } from 'socket.io-client';
import { setupRealtime } from '../realtime';
import { makeStore, tokenFor, ensureTestSecret, cleanup } from './helpers';
import type { GraphStore } from '../store/graphStore';
import type { Operation } from '../types';

interface Harness {
  server: http.Server;
  io: ReturnType<typeof setupRealtime>;
  store: GraphStore;
  dir: string;
  url: string;
}

async function start(): Promise<Harness> {
  ensureTestSecret();
  const made = makeStore();
  const app = express();
  const server = http.createServer(app);
  const io = setupRealtime(server, made.store);
  await new Promise<void>((resolve) => server.listen(resolve));
  const port = (server.address() as any).port;
  return { server, io, store: made.store, dir: made.dir, url: `http://localhost:${port}` };
}

function connect(h: Harness, role: 'editor' | 'viewer' = 'editor', graphId = 'default'): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = Client(h.url, { auth: { token: tokenFor(h.store, `u-${Math.random()}`, role) }, transports: ['websocket'] });
    sock.on('connect', () => {
      sock.emit('join_graph', graphId);
      // Wait a tick for the join to process.
      setTimeout(() => resolve(sock), 30);
    });
    sock.on('connect_error', reject);
  });
}

function waitFor<T>(sock: Socket, event: string, timeout = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { sock.off(event); reject(new Error(`timeout waiting ${event}`)); }, timeout);
    sock.once(event, (data: T) => { clearTimeout(timer); resolve(data); });
  });
}

function makeOp(over: Partial<Operation> = {}): Operation {
  return {
    opId: `c:${Math.floor(Math.random() * 1e9)}`,
    graphId: 'default',
    type: 'add_node',
    timestamp: Date.now(),
    payload: { id: `n-${Math.floor(Math.random() * 1e9)}`, title: 'Op', description: '', tags: [] },
    ...over,
  } as Operation;
}

describe('Realtime collaboration', () => {
  let h: Harness;
  let clients: Socket[] = [];

  beforeEach(async () => {
    h = await start();
    h.store.createGraph('default');
  });

  afterEach(() => {
    for (const c of clients) c.close();
    clients = [];
    try {
      h.io.close();
      h.server.close();
    } catch {
      /* already closed */
    }
    cleanup(h.dir);
  });

  test('rejects unauthenticated connections', async () => {
    const sock = Client(h.url, { transports: ['websocket'] });
    const err = await waitFor<Error>(sock, 'connect_error');
    expect(err.message).toBe('unauthorized');
    sock.close();
  });

  test('broadcasts operations between two authenticated clients', async () => {
    const c1 = await connect(h, 'editor');
    const c2 = await connect(h, 'editor');
    clients = [c1, c2];
    const op = makeOp({ type: 'add_node', payload: { id: 'nA', title: 'A', description: '', tags: [] } });

    const got = waitFor<Operation>(c2, 'broadcast_op');
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);

    const [opAck, op2] = await Promise.all([ack, got]);
    expect(opAck.ok).toBe(true);
    expect(op2.type).toBe('add_node');
    // Server applied it to durable store.
    expect(h.store.getGraph('default').nodes.find((n) => n.id === 'nA')?.title).toBe('A');
  });

  test('acknowledges duplicate operations without re-applying', async () => {
    const c1 = await connect(h, 'editor');
    clients = [c1];
    const op = makeOp({ opId: 'dup:1', payload: { id: 'nD', title: 'D', description: '', tags: [] } });

    const ack1 = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    await ack1;

    const ack2 = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    const second = await ack2;
    expect(second.ok).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(h.store.getGraph('default').nodes.filter((n) => n.id === 'nD').length).toBe(1);
  });

  test('rejects invalid operations with ok:false ack', async () => {
    const c1 = await connect(h, 'editor');
    clients = [c1];
    // Edge referencing a missing node → validation failure.
    const op = makeOp({ type: 'add_edge', payload: { id: 'e1', from: 'missing-a', to: 'missing-b' } });
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    const got = await ack;
    expect(got.ok).toBe(false);
    expect(got.error).toBeTruthy();
  });

  test('rejects cross-graph operations', async () => {
    h.store.createGraph('other');
    const c1 = await connect(h, 'editor', 'default');
    clients = [c1];
    const op = makeOp({ graphId: 'other' }); // op claims another graph
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    const got = await ack;
    expect(got.ok).toBe(false);
  });

  test('rejects reserved server op ids', async () => {
    const c1 = await connect(h, 'editor');
    clients = [c1];
    const op = makeOp({ opId: 'srv:forged' });
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    const got = await ack;
    expect(got.ok).toBe(false);
  });

  test('rejects malformed operation payload', async () => {
    const c1 = await connect(h, 'editor');
    clients = [c1];
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', { hello: 'not-an-op' });
    const got = await ack;
    expect(got.ok).toBe(false);
  });

  test('viewer is forbidden from mutating operations', async () => {
    const c1 = await connect(h, 'viewer');
    clients = [c1];
    const op = makeOp({ type: 'add_node', payload: { id: 'nV', title: 'V', description: '', tags: [] } });
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    const got = await ack;
    expect(got.ok).toBe(false);
    expect(got.error).toContain('editor');
    // Nothing applied to the store.
    expect(h.store.getGraph('default').nodes.find((n) => n.id === 'nV')).toBeUndefined();
  });

  test('update_edge updates an existing edge label and broadcasts', async () => {
    const c1 = await connect(h, 'editor');
    clients = [c1];
    // Seed two nodes + an edge directly on the store.
    h.store.addNode({ graphId: 'default', id: 'nX', title: 'X', description: '', tags: [], x: 0, y: 0 });
    h.store.addNode({ graphId: 'default', id: 'nY', title: 'Y', description: '', tags: [], x: 40, y: 40 });
    h.store.addEdge({ graphId: 'default', id: 'e1', from: 'nX', to: 'nY', directed: true });

    const op = makeOp({ type: 'update_edge', payload: { id: 'e1', updates: { label: 'depends on' } } });
    const ack = waitFor<any>(c1, 'op_ack');
    c1.emit('operation', op);
    const got = await ack;
    expect(got.ok).toBe(true);
    const edge = h.store.getGraph('default').edges.find((e) => e.id === 'e1');
    expect(edge?.label).toBe('depends on');
  });

  test('graph:load returns authoritative snapshot after joining', async () => {
    h.store.addNode({ graphId: 'default', title: 'Existing' });
    // Registers the graph:load listener BEFORE sending join_graph so the
    // authoritative snapshot is not missed.
    const c1 = Client(h.url, {
      auth: { token: tokenFor(h.store, 'u-load', 'editor') },
      transports: ['websocket'],
    });
    clients = [c1];
    await new Promise<void>((res, rej) => {
      c1.on('connect_error', rej);
      c1.on('connect', () => res());
    });
    const load = waitFor<any>(c1, 'graph:load');
    c1.emit('join_graph', 'default');
    const got = await load;
    expect(got.graph.nodes.map((n: any) => n.title)).toContain('Existing');
  });
});

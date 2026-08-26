/**
 * Realtime collaboration server (Socket.io).
 *
 * Security/robustness properties:
 *  - Connections are authenticated via the same signed JWT used by the API.
 *  - Every connection is scoped to exactly one graph room; operations and
 *    broadcasts never cross graph boundaries.
 *  - The client never applies an op on the server's behalf; the server
 *    validates and applies every operation against the durable store and
 *    emits acks + broadcasts.
 *  - Duplicate ops (by opId) are acknowledged as duplicate without re-apply.
 */

import { Server } from 'socket.io';
import { verifyWsToken, AuthToken } from '../auth';
import { graphStore } from '../auth/storeProvider';
import { GraphStore } from '../store/graphStore';
import { Operation, Role } from '../types';
import { applyOperation, normalizeOp, validateOperationShape, isServerOpId } from './operations';
import { AppError } from '../store/error';

interface ClientState {
  auth: AuthToken;
  graphId: string;
}

const ROLE_SORT: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };

const roomPrefix = 'graph:';

export function setupRealtime(httpServer: any, store?: GraphStore) {
  const activeStore = store ?? graphStore;
  const io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins(),
      allowedHeaders: ['*'],
      credentials: false,
    },
    maxHttpBufferSize: 1e6, // 1MB max payload per event
  });

  const clients = new Map<string, ClientState>();
  const log = (msg: string) => {
    if (process.env.NODE_ENV !== 'test') console.log(`[realtime] ${msg}`);
  };

  io.use((socket, next) => {
    const token = (socket.handshake.auth?.token as string) ?? null;
    const auth = verifyWsToken(token);
    if (!auth) {
      return next(new Error('unauthorized'));
    }
    // Align with the REST layer: reject tokens for accounts that no longer
    // exist (or whose role was revoked), rather than trusting the token claim
    // and letting a stale/deleted account mutate over the socket.
    const liveUser = activeStore.findUserById(auth.sub);
    if (!liveUser) {
      return next(new Error('unauthorized'));
    }
    socket.data.auth = { ...auth, role: liveUser.role };
    next();
  });

  io.on('connection', (socket) => {
    const auth = socket.data.auth as AuthToken;
    let graphId = 'default';
    socket.join(roomFor(graphId));
    clients.set(socket.id, { auth, graphId });
    log(`client ${socket.id} joined graph ${graphId} (role=${auth.role})`);

    socket.on('join_graph', (raw: unknown) => {
      const id = typeof raw === 'string' && raw ? raw : 'default';
      if (!/^[A-Za-z0-9._:-]{1,120}$/.test(id)) {
        return socket.emit('join_error', { error: 'Invalid graph id' });
      }
      socket.leave(roomFor(graphId));
      graphId = id;
      socket.join(roomFor(graphId));
      const state = clients.get(socket.id);
      if (state) state.graphId = graphId;
      log(`client ${socket.id} joined graph ${graphId}`);
      // Send the authoritative graph snapshot to the joining client.
      socket.emit('graph:load', { graphId, graph: activeStore.getGraph(graphId) });
    });

    socket.on('operation', (raw: unknown) => {
      const state = clients.get(socket.id);
      if (!state) return;
      if (!validateOperationShape(raw)) {
        return socket.emit('op_ack', { ok: false, error: 'Malformed operation', opId: null, graphId: state.graphId });
      }
      const incoming = raw as Operation;
      const incomingGraphId = String(incoming.graphId ?? 'default');
      if (incomingGraphId !== state.graphId) {
        // Cross-graph operation rejection.
        return socket.emit('op_ack', {
          ok: false,
          error: 'Operation targets a different graph than the client is connected to',
          opId: incoming.opId,
          graphId: incomingGraphId,
        });
      }
      if (isServerOpId(incoming.opId)) {
        return socket.emit('op_ack', { ok: false, error: 'Reserved op id', opId: incoming.opId, graphId: incomingGraphId });
      }
      // Authorization: only editor+ may mutate via the socket. Reads are
      // satisfied through graph:load / sync_request which are role-agnostic.
      const liveUser = activeStore.findUserById(state.auth.sub);
      const liveRole = liveUser?.role ?? state.auth.role;
      if (!ROLE_SORT[liveRole] || ROLE_SORT[liveRole] < ROLE_SORT.editor) {
        return socket.emit('op_ack', { ok: false, error: 'Forbidden: editor role required', opId: incoming.opId, graphId: incomingGraphId });
      }
      // Idempotency: record the op first; already-seen opIds are not re-applied.
      const { accepted, duplicate } = activeStore.recordOperation(incoming);
      if (!accepted) {
        return socket.emit('op_ack', { ok: true, duplicate: true, opId: incoming.opId, graphId: incomingGraphId });
      }
      const op: Operation = { ...normalizeOp(incoming), actorId: state.auth.sub };
      try {
        applyOperation(activeStore, op);
        void activeStore.persistNow();
        socket.emit('op_ack', { ok: true, opId: op.opId, graphId: op.graphId });
        socket.to(roomFor(state.graphId)).emit('broadcast_op', op);
      } catch (e: unknown) {
        const message = e instanceof AppError ? e.message : 'Operation failed';
        socket.emit('op_ack', { ok: false, error: message, opId: op.opId, graphId: op.graphId });
      }
    });

    socket.on('sync_request', () => {
      socket.emit('graph:load', { graphId, graph: activeStore.getGraph(graphId) });
    });

    socket.on('disconnect', () => {
      clients.delete(socket.id);
      log(`client ${socket.id} disconnected`);
    });
  });

  return io;
}

function roomFor(graphId: string): string {
  return `${roomPrefix}${graphId}`;
}

function allowedOrigins(): string[] {
  const explicit = process.env.CORS_ORIGIN;
  if (explicit) {
    return explicit.split(',').map((s) => s.trim()).filter(Boolean);
  }
  // Dev default — local Vite dev server. Production must set CORS_ORIGIN.
  return ['http://localhost:3000', 'http://localhost:5173'];
}

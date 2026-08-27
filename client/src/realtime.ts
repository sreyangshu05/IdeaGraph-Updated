/**
 * Realtime collaboration client.
 *
 * Protocol (matches server/src/realtime/):
 *  - Connect via Socket.io with the signed JWT in the handshake auth.
 *  - Join a single graph room. The server replies with graph:load (authoritative
 *    snapshot). Reconnect re-emits join_graph to re-enter the room and receive a
 *    fresh snapshot (reconciling any ops missed while offline).
 *  - Mutating ops are applied optimistically for instant UI, then removed from
 *    the ack-based offline queue only once the server answers op_ack ok. The
 *    server echoes the op to OTHER sockets as broadcast_op; we never apply our
 *    own op from a broadcast (server excludes the sender).
 *  - Connection status is published for the offline/reconnecting banner.
 */

import { io, Socket } from 'socket.io-client';
import { getToken } from './auth';
import { useGraphStore } from './state/store';
import { enqueue, dropOp, readQueue } from './offlineQueue';
import { Op } from './types';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'unauthorized';

type StatusListener = (status: ConnectionStatus) => void;

let socket: Socket | null = null;
let currentGraphId = 'default';
const statusListeners = new Set<StatusListener>();
let status: ConnectionStatus = 'offline';
const SERVER_URL = import.meta.env.VITE_SERVER_URL || (import.meta.env.DEV ? 'http://localhost:4000' : '');

function setStatus(next: ConnectionStatus) {
  if (status === next) return;
  status = next;
  for (const fn of statusListeners) fn(status);
}

export function getConnectionStatus(): ConnectionStatus {
  return status;
}

/**
 * Ask the server to re-send the authoritative snapshot (graph:load) for the
 * current graph. Used after REST-only mutations (e.g. snapshot restore) that
 * do not broadcast over the socket, so the local canvas reconciles.
 */
export function requestSync(): void {
  if (socket?.connected) {
    socket.emit('sync_request');
  }
}

export function subscribeStatus(fn: StatusListener): () => void {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

/** Apply a server-shaped op to the local store. */
export function applyOperationToStore(op: Op): void {
  const s = useGraphStore.getState();
  const p = (op.payload ?? {}) as Record<string, unknown>;
  switch (op.type) {
    case 'add_node': {
      s.upsertNode({
        id: String(p.id),
        graphId: op.graphId,
        title: String(p.title ?? ''),
        description: String(p.description ?? ''),
        tags: Array.isArray(p.tags) ? p.tags.filter((t): t is string => typeof t === 'string') : [],
        x: typeof p.x === 'number' ? p.x : 0,
        y: typeof p.y === 'number' ? p.y : 0,
        createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
        updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
      });
      break;
    }
    case 'update_node': {
      const updates = (p.updates ?? {}) as Record<string, unknown>;
      const current = s.nodes.find((n) => n.id === p.id);
      if (!current) break;
      s.upsertNode({
        ...current,
        title: updates.title !== undefined ? String(updates.title) : current.title,
        description: updates.description !== undefined ? String(updates.description) : current.description,
        tags: Array.isArray(updates.tags) ? updates.tags.filter((t): t is string => typeof t === 'string') : current.tags,
        x: updates.x !== undefined ? Number(updates.x) : current.x,
        y: updates.y !== undefined ? Number(updates.y) : current.y,
        updatedAt: Date.now(),
      });
      break;
    }
    case 'delete_node':
      s.removeNode(String(p.id));
      break;
    case 'add_edge': {
      s.upsertEdge({
        id: String(p.id),
        graphId: op.graphId,
        from: String(p.from),
        to: String(p.to),
        label: p.label !== undefined ? String(p.label) : undefined,
        directed: p.directed === undefined ? true : Boolean(p.directed),
        weight: typeof p.weight === 'number' ? p.weight : undefined,
        createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
      });
      break;
    }
    case 'update_edge': {
      const updates = (p.updates ?? {}) as Record<string, unknown>;
      const current = s.edges.find((e) => e.id === p.id);
      if (!current) break;
      s.upsertEdge({
        ...current,
        label: updates.label === undefined ? current.label : updates.label === null || updates.label === '' ? undefined : String(updates.label),
        weight: updates.weight === undefined ? current.weight : updates.weight === null ? undefined : Number(updates.weight),
        directed: updates.directed === undefined ? current.directed : Boolean(updates.directed),
      });
      break;
    }
    case 'delete_edge':
      s.removeEdge(String(p.id));
      break;
    case 'create_group':
      // Server assigns the group id and broadcasts authoritative state; the
      // client reconciles the full snapshot on join/reconnect, so no local
      // upsert (which would guess the id). Forward-compat no-op.
      break;
    case 'update_group': {
      const updates = (p.updates ?? {}) as Record<string, unknown>;
      const current = s.groups.find((g) => g.id === p.id);
      if (!current) break;
      s.upsertGroup({
        ...current,
        title: updates.title !== undefined ? String(updates.title) : current.title,
        nodeIds: Array.isArray(updates.nodeIds) ? updates.nodeIds.filter((v): v is string => typeof v === 'string') : current.nodeIds,
        updatedAt: Date.now(),
      });
      break;
    }
    case 'delete_group':
      s.removeGroup(String(p.id));
      break;
    default:
      // Unknown op types are ignored (forward compat).
      break;
  }
}

type OnError = (msg: string) => void;

export function connectRealtime(opts?: { graphId?: string; onOpError?: OnError }): Socket | null {
  const graphId = opts?.graphId || 'default';
  const onOpError = opts?.onOpError ?? (() => {});

  const token = getToken();
  if (!token) {
    setStatus('unauthorized');
    return null;
  }

  disconnectRealtime();
  currentGraphId = graphId;
  socket = io(SERVER_URL || '/', {
    transports: ['websocket'],
    auth: { token },
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 4000,
  });

  socket.on('connect', () => {
    setStatus('connected');
    socket?.emit('join_graph', currentGraphId);
  });

  socket.on('disconnect', (reason) => {
    setStatus(reason === 'io server disconnect' ? 'offline' : 'reconnecting');
  });

  socket.on('connect_error', (err) => {
    const msg = err?.message ?? '';
    if (msg.toLowerCase().includes('unauthorized')) setStatus('unauthorized');
    else setStatus('reconnecting');
  });

  socket.on('graph:load', (payload: { graphId: string; graph: unknown }) => {
    const graph = (payload.graph ?? {}) as { nodes?: unknown[]; edges?: unknown[]; groups?: unknown[] };
    const normalizeNodes = (nodes: unknown[]): ReturnType<typeof useGraphStore.getState>['nodes'] =>
      nodes.map((n) => {
        const nn = n as { id?: unknown; title?: unknown; description?: unknown; tags?: unknown; x?: unknown; y?: unknown; createdAt?: unknown; updatedAt?: unknown };
        return {
          id: String(nn.id),
          graphId: payload.graphId,
          title: String(nn.title ?? ''),
          description: String(nn.description ?? ''),
          tags: Array.isArray(nn.tags) ? nn.tags.filter((t): t is string => typeof t === 'string') : [],
          x: typeof nn.x === 'number' ? nn.x : 0,
          y: typeof nn.y === 'number' ? nn.y : 0,
          createdAt: typeof nn.createdAt === 'number' ? nn.createdAt : Date.now(),
          updatedAt: typeof nn.updatedAt === 'number' ? nn.updatedAt : Date.now(),
        };
      });
    const normalizeEdges = (edges: unknown[]): ReturnType<typeof useGraphStore.getState>['edges'] =>
      edges.map((e) => {
        const ee = e as { id?: unknown; from?: unknown; to?: unknown; label?: unknown; directed?: unknown; weight?: unknown; createdAt?: unknown };
        return {
          id: String(ee.id),
          graphId: payload.graphId,
          from: String(ee.from),
          to: String(ee.to),
          label: ee.label !== undefined ? String(ee.label) : undefined,
          directed: ee.directed === undefined ? true : Boolean(ee.directed),
          weight: typeof ee.weight === 'number' ? ee.weight : undefined,
          createdAt: typeof ee.createdAt === 'number' ? ee.createdAt : Date.now(),
        };
      });
    const normalizeGroups = (groups: unknown[]): ReturnType<typeof useGraphStore.getState>['groups'] =>
      groups.map((g) => {
        const gg = g as { id?: unknown; title?: unknown; nodeIds?: unknown };
        return {
          id: String(gg.id),
          graphId: payload.graphId,
          title: String(gg.title ?? ''),
          nodeIds: Array.isArray(gg.nodeIds) ? gg.nodeIds.filter((v): v is string => typeof v === 'string') : [],
          createdAt: 0,
          updatedAt: 0,
        };
      });
    useGraphStore.getState().load(
      payload.graphId,
      {
        nodes: normalizeNodes(graph.nodes ?? []),
        edges: normalizeEdges(graph.edges ?? []),
        groups: normalizeGroups(graph.groups ?? []),
      },
    );

    // Replay any ops queued while offline. The snapshot above replaces local
    // state, so backlog ops must be re-applied. Acks drop them only once the
    // server has accepted them; duplicates (already applied) are acked as
    // duplicate and dropped too.
    if (socket?.connected) {
      // Only replay ops targeted at the graph we are currently connected to.
      // Offline ops for a *different* graph must not be flushed into this
      // room (the server would reject them as cross-graph and they'd be
      // dropped, silently losing the edit). They stay queued for when the
      // user returns to that graph.
      const current = useGraphStore.getState().graphId || 'default';
      for (const op of readQueue()) {
        if ((op.graphId || 'default') === current) sendOperation(op);
      }
    }
  });

  socket.on('op_ack', (ack: { ok: boolean; duplicate?: boolean; error?: string; opId: string; graphId: string }) => {
    // The op is durable (or irrecoverably rejected) → drop it from the queue.
    dropOp(ack.opId);
    if (!ack.ok && ack.error) {
      onOpError(ack.error);
    }
  });

  socket.on('broadcast_op', (op: unknown) => {
    applyOperationToStore(op as Op);
  });

  return socket;
}

export function disconnectRealtime(): void {
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  setStatus('offline');
}

/**
 * Send a mutating operation. Applies it optimistically for instant UI, then:
 *  - if connected, sends it immediately (queue cleared on ack);
 *  - if disconnected, persists it to the ack-based offline queue for replay;
 *    the reconnect flow re-sends queued ops.
 */
export function sendOperation(op: Op): void {
  applyOperationToStore(op);
  if (socket?.connected) {
    socket.emit('operation', op);
  } else {
    enqueue(op);
  }
}

/**
 * Immediately load the graph snapshot and flip the store into the loaded
 * state (used for the initial / non-realtime path).
 */
export function loadGraph(graphId: string, graph: { nodes: unknown[]; edges: unknown[]; groups: unknown[] }): void {
  useGraphStore.getState().setGraphId(graphId);
  connectRealtime({ graphId });
}

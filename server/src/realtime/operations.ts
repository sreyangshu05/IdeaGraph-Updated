/**
 * Deterministic server-side application of collaborative operations.
 *
 * Conflict strategy (documented in README):
 *  - Every operation carries a globally-unique opId; the server records
 *    applied ops in an append-only log and rejects duplicates.
 *  - Adds and deletes are applied once, idempotently, keyed by resource id.
 *  - Field updates use last-write-wins on the server, applied in the
 *    order operations were accepted.
 *  - Operations are scoped to a single graph and validated against the
 *    current graph state so invalid payloads (bad endpoints, orphaned
 *    edges, cross-graph ids) are rejected and reported to the sender.
 * This is a pragmatic CRDT-for-your-scale strategy: no OT/rich edits.
 */

import { GraphStore } from '../store/graphStore';
import { Operation, GraphNode, GraphEdge } from '../types';
import { AppError, ValidationError } from '../store/error';

/** Server-assigned ops (snapshot, etc.) use this prefix. */
const SERVER_OP_PREFIX = 'srv:';

export function isServerOpId(opId: string): boolean {
  return opId.startsWith(SERVER_OP_PREFIX);
}

export function validateOperationShape(op: unknown): op is Operation {
  if (!op || typeof op !== 'object') return false;
  const o = op as Record<string, unknown>;
  const opId = o.opId;
  const type = o.type;
  const graphId = o.graphId;
  const timestamp = o.timestamp;
  const payload = o.payload;
  return (
    typeof opId === 'string' &&
    opId.length > 0 &&
    typeof type === 'string' &&
    typeof graphId === 'string' &&
    graphId.length > 0 &&
    typeof timestamp === 'number' &&
    payload !== null &&
    typeof payload === 'object'
  );
}

/** Coerce an unknown value to a clean array of tags. */
function toTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string').slice(0, 24);
}

/**
 * Apply an operation against the store. Throws AppError/ValidationError
 * for invalid or unauthorised operations.
 */
export function applyOperation(store: GraphStore, op: Operation): void {
  const graphId = op.graphId;
  if (!store.getGraph(graphId) && !isServerOpId(op.opId) && op.type !== 'create_graph') {
    // Allow ops only on existing graphs (clients join existing graphs).
    throw new AppError('GRAPH_NOT_FOUND', 'Graph does not exist', 404);
  }
  const p = (op.payload ?? {}) as Record<string, unknown>;

  switch (op.type) {
    case 'create_graph': {
      store.createGraph(graphId);
      store.createSnapshot(graphId, { reason: 'created', createdBy: op.actorId });
      return;
    }
    case 'add_node': {
      store.addNode({
        graphId,
        id: asString(p.id),
        title: asString(p.title),
        description: asString(p.description),
        tags: toTags(p.tags),
        x: asNumber(p.x),
        y: asNumber(p.y),
        createdBy: op.actorId,
      });
      return;
    }
    case 'update_node': {
      const updates = (p.updates ?? {}) as Record<string, unknown>;
      const updated = store.updateNode(
        graphId,
        asString(p.id),
        {
          title: updates.title === undefined ? undefined : asString(updates.title),
          description: updates.description === undefined ? undefined : asString(updates.description),
          tags: updates.tags === undefined ? undefined : toTags(updates.tags),
          x: updates.x === undefined ? undefined : asNumber(updates.x),
          y: updates.y === undefined ? undefined : asNumber(updates.y),
        },
        op.actorId,
      );
      if (!updated) throw new AppError('NODE_NOT_FOUND', 'Node not found', 404);
      return;
    }
    case 'delete_node': {
      if (!store.deleteNode(graphId, asString(p.id))) {
        throw new AppError('NODE_NOT_FOUND', 'Node not found', 404);
      }
      return;
    }
    case 'add_edge': {
      store.addEdge({
        graphId,
        id: asString(p.id),
        from: asString(p.from),
        to: asString(p.to),
        label: p.label === undefined ? undefined : asString(p.label),
        directed: p.directed === undefined ? true : Boolean(p.directed),
        weight: p.weight === undefined ? undefined : asNumber(p.weight),
        createdBy: op.actorId,
      } as Partial<GraphEdge> & { graphId: string; from: string; to: string });
      return;
    }
    case 'delete_edge': {
      if (!store.deleteEdge(graphId, asString(p.id))) {
        throw new AppError('EDGE_NOT_FOUND', 'Edge not found', 404);
      }
      return;
    }
    case 'update_edge': {
      const updates = (p.updates ?? {}) as Record<string, unknown>;
      const updated = store.updateEdge(
        graphId,
        asString(p.id),
        {
          label: updates.label === undefined ? undefined : updates.label === null || updates.label === '' ? null : String(updates.label),
          weight: updates.weight === undefined ? undefined : updates.weight === null ? null : asNumber(updates.weight),
          directed: updates.directed === undefined ? undefined : Boolean(updates.directed),
        },
        op.actorId,
      );
      if (!updated) throw new AppError('EDGE_NOT_FOUND', 'Edge not found', 404);
      return;
    }
    case 'create_group': {
      store.createGroup(graphId, asString(p.title), Array.isArray(p.nodeIds) ? p.nodeIds.filter((v): v is string => typeof v === 'string') : []);
      return;
    }
    case 'update_group': {
      const updates = (p.updates ?? {}) as Record<string, unknown>;
      const updated = store.updateGroup(
        graphId,
        asString(p.id),
        {
          title: updates.title === undefined ? undefined : asString(updates.title),
          nodeIds: updates.nodeIds === undefined ? undefined : Array.isArray(updates.nodeIds) ? updates.nodeIds.filter((v): v is string => typeof v === 'string') : undefined,
        },
      );
      if (!updated) throw new AppError('GROUP_NOT_FOUND', 'Group not found', 404);
      return;
    }
    case 'delete_group': {
      if (!store.deleteGroup(graphId, asString(p.id))) {
        throw new AppError('GROUP_NOT_FOUND', 'Group not found', 404);
      }
      return;
    }
    case 'snapshot': {
      store.createSnapshot(graphId, { reason: p.reason ? String(p.reason) : undefined, createdBy: op.actorId });
      return;
    }
    default:
      throw new ValidationError(`Unknown operation type: ${op.type}`);
  }
}

function normalizeOp(raw: Operation): Operation {
  const graphId = String(raw.graphId ?? 'default');
  return { ...raw, graphId, payload: (raw.payload ?? {}) as Record<string, unknown> };
}

function asString(v: unknown): string {
  return v === undefined || v === null ? '' : String(v);
}

function asNumber(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export { normalizeOp };

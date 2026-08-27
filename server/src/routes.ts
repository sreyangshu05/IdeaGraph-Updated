/**
 * REST API for IdeaGraph.
 *
 * All mutating endpoints require a signed JWT (see auth). Errors are
 * returned in a consistent structured shape:
 *
 *   { "error": { "code", "message", "details"? } }
 *
 * Secrets and stack traces are never exposed to clients.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';
import { parse as parseCsv } from 'csv-parse/sync';
import { graphStore } from './auth/storeProvider';
import { GraphStore } from './store/graphStore';
import { hashPassword, verifyPassword, PASSWORD_MIN_LENGTH } from './auth/password';
import { optionalAuth, requireAuth, requireRole, signToken, AuthedRequest, AuthToken } from './auth';
import { AppError, ValidationError, NotFoundError } from './store/error';
import { GraphNode, GraphEdge, Role, PublicUser, User, hasRole, GraphData } from './types';
import { resolveProvider, aiProviderDefaults } from './ai/provider';
import { autoTag, findDuplicates, suggestRelationships, summarizeGraph } from './ai/features';

/**
 * Build the REST API router bound to a specific store instance.
 * Production uses the shared singleton store; tests inject an isolated
 * temp-dir store for hermetic suites.
 */
export function createApi(store: GraphStore): Router {
  const api = Router();
  wire(api, store);
  return api;
}

export const api = createApi(graphStore);

// The realtime layer sets this after Socket.IO is bootstrapped so REST-only
// mutations that bypass the operation log (e.g. snapshot restore) can push the
// authoritative snapshot to every connected client in a graph's room. Until it
// is wired it is a no-op, so the API works standalone (e.g. in tests).
let realtimeBroadcastToGraph: (graphId: string) => void = () => {};
export function setRealtimeBroadcastToGraph(fn: (graphId: string) => void): void {
  realtimeBroadcastToGraph = fn;
}

function wire(api: Router, graphStore: GraphStore) {

// ---------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

api.use((req: Request, res: Response, next: NextFunction) => {
  (req as AuthedRequest).id = randomUUID();
  next();
});

function sendError(res: Response, status: number, code: string, message: string, details?: Record<string, unknown>) {
  const body: Record<string, unknown> = { error: { code, message } };
  if (details) (body.error as Record<string, unknown>).details = details;
  res.status(status).json(body);
}

// Error-handling middleware is registered LAST in `wire()` (after all
// routes) so every `next(err)` is caught here.

// ---------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------
api.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'ideagraph', ts: Date.now() });
});

// ---------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------
api.post(
  '/auth/register',
  asyncHandler(async (req, res) => {
    const { email, password, requestAdmin } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof email !== 'string' || typeof password !== 'string') {
      throw new ValidationError('email and password are required');
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      throw new ValidationError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
    }
    const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const adminPassword = process.env.ADMIN_PASSWORD;
    const isFreshDeployment = graphStore.listUsers().length === 0;
    if (isFreshDeployment && (adminEmail || adminPassword) && (email.trim().toLowerCase() !== adminEmail || password !== adminPassword)) {
      throw new AppError('INVALID_ADMIN_BOOTSTRAP', 'Use the configured administrator email and password for the first account', 403);
    }
    // SECURITY: registration is always least-privilege (viewer). A client can
    // never request a role — a supplied `role` body field is ignored. The first
    // account in a fresh deployment is bootstrapped to admin by the store.
    const { hash, salt } = await hashPassword(password);
    const user = await graphStore.createUser({ email, passwordHash: hash, passwordSalt: salt, role: 'viewer', requestedAdmin: requestAdmin === true });
    if (requestAdmin === true && user.role !== 'admin') {
      await graphStore.createAccessRequest(user.id, 'admin');
    }
    const token = signToken(user.id, user.role);
    res.status(201).json({ user: publicUser(user), token });
  }),
);

api.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const { email, password } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof email !== 'string' || typeof password !== 'string') {
      throw new ValidationError('email and password are required');
    }
    const user = graphStore.findUserByEmail(email);
    const valid = user ? await verifyPassword(password, user.passwordHash, user.passwordSalt) : false;
    if (!valid || !user) {
      // Same response whether the account exists or not (no user enumeration).
      throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
    }
    const token = signToken(user.id, user.role);
    res.json({ user: publicUser(user), token });
  }),
);

api.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  const user = graphStore.findUserById((req.auth as AuthToken).sub);
  if (!user) return sendError(res, 401, 'UNAUTHORIZED', 'Account no longer exists');
  res.json({ user: publicUser(user) });
});

// ---------------------------------------------------------------------
// User management (admin)
// ---------------------------------------------------------------------
api.get('/users', requireRole('admin'), (_req, res) => {
  res.json({ users: graphStore.listUsers().map(publicUser) });
});

api.patch(
  '/users/:id/role',
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const { role } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof role !== 'string' || !hasRole(role as Role, 'viewer')) {
      throw new ValidationError('Invalid role');
    }
    if (req.params.id === (req as AuthedRequest).auth!.sub) {
      throw new AppError('ROLE_SELF_CHANGE', 'Admins cannot change their own role', 400);
    }
    const user = await graphStore.updateUserRole(req.params.id, role as Role);
    if (!user) throw new NotFoundError('User not found');
    res.json({ user: publicUser(user) });
  }),
);

api.get('/access-requests', requireRole('admin'), (_req, res) => {
  const requests = graphStore.listAccessRequests().map((request) => ({
    ...request,
    user: graphStore.findUserById(request.userId) ? publicUser(graphStore.findUserById(request.userId)!) : null,
  }));
  res.json({ requests });
});

api.post(
  '/access-requests',
  requireAuth,
  asyncHandler(async (req, res) => {
    const requestedRole = (req.body as Record<string, unknown> | undefined)?.role;
    if (requestedRole !== 'editor' && requestedRole !== 'admin') throw new ValidationError('Invalid requested role');
    const userId = (req as AuthedRequest).auth!.sub;
    const request = await graphStore.createAccessRequest(userId, requestedRole);
    res.status(201).json({ request });
  }),
);

api.patch(
  '/access-requests/:id',
  requireRole('admin'),
  asyncHandler(async (req, res) => {
    const status = (req.body as Record<string, unknown> | undefined)?.status;
    if (status !== 'approved' && status !== 'rejected') throw new ValidationError('Invalid request status');
    const request = await graphStore.resolveAccessRequest(req.params.id, status);
    if (!request) throw new NotFoundError('Access request not found');
    res.json({ request });
  }),
);

// ---------------------------------------------------------------------
// Graphs
// ---------------------------------------------------------------------
const GRAPH_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

function graphIdFromParam(raw: string): string {
  if (!GRAPH_ID_RE.test(raw)) throw new ValidationError('Invalid graph id');
  return raw;
}

api.get('/graphs', optionalAuth, (_req, res) => {
  const ids = graphStore.listGraphIds();
  res.json({ graphs: ids.map((id) => ({ id, graph: graphStore.getGraph(id) })) });
});

api.get('/graphs/:id', optionalAuth, (req, res) => {
  const graphId = graphIdFromParam(req.params.id);
  res.json({ id: graphId, graph: graphStore.getGraph(graphId) });
});

api.post(
  '/graphs',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof body.id === 'string' && body.id ? body.id : randomUUID();
    if (!GRAPH_ID_RE.test(id)) throw new ValidationError('Invalid graph id');
    if (graphStore.listGraphIds().includes(id)) {
      throw new AppError('GRAPH_EXISTS', 'A graph with this id already exists', 409);
    }
    const graph = graphStore.createGraph(id);
    graphStore.createSnapshot(id, { reason: 'created', createdBy: (req as AuthedRequest).auth!.sub });
    await graphStore.persistNow();
    res.status(201).json({ id, graph });
  }),
);

// ---------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------
api.get('/graphs/:id/nodes', optionalAuth, (req, res) => {
  const graphId = graphIdFromParam(req.params.id);
  res.json({ nodes: graphStore.getGraph(graphId).nodes });
});

api.post(
  '/graphs/:id/nodes',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const node = graphStore.addNode({
      graphId,
      title: typeof body.title === 'string' ? body.title : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      tags: stringArray(body.tags),
      x: typeof body.x === 'number' ? body.x : undefined,
      y: typeof body.y === 'number' ? body.y : undefined,
      createdBy: (req as AuthedRequest).auth!.sub,
    });
    await graphStore.persistNow();
    res.status(201).json({ node });
  }),
);

api.get('/graphs/:id/nodes/:nodeId', optionalAuth, (req, res) => {
  const graphId = graphIdFromParam(req.params.id);
  const node = graphStore.getNode(graphId, req.params.nodeId);
  if (!node) throw new NotFoundError('Node not found');
  res.json({ node });
});

api.patch(
  '/graphs/:id/nodes/:nodeId',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const allowed: (keyof { title: string; description: string; tags: string[]; x: number; y: number })[] = [
      'title',
      'description',
      'tags',
      'x',
      'y',
    ];
    const updates: Record<string, unknown> = {};
    for (const key of allowed) {
      if (body[key] !== undefined) updates[key] = body[key];
    }
    const node = graphStore.updateNode(graphId, req.params.nodeId, updates as never, (req as AuthedRequest).auth!.sub);
    if (!node) throw new NotFoundError('Node not found');
    await graphStore.persistNow();
    res.json({ node });
  }),
);

api.delete(
  '/graphs/:id/nodes/:nodeId',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    if (!graphStore.deleteNode(graphId, req.params.nodeId)) throw new NotFoundError('Node not found');
    await graphStore.persistNow();
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------------
// Edges
// ---------------------------------------------------------------------
api.post(
  '/graphs/:id/edges',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const edge = graphStore.addEdge({
      graphId,
      from: String(body.from ?? ''),
      to: String(body.to ?? ''),
      label: typeof body.label === 'string' ? body.label : undefined,
      directed: typeof body.directed === 'boolean' ? body.directed : true,
      weight: typeof body.weight === 'number' ? body.weight : undefined,
      createdBy: (req as AuthedRequest).auth!.sub,
    });
    await graphStore.persistNow();
    res.status(201).json({ edge });
  }),
);

api.delete(
  '/graphs/:id/edges/:edgeId',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    if (!graphStore.deleteEdge(graphId, req.params.edgeId)) throw new NotFoundError('Edge not found');
    await graphStore.persistNow();
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------
api.post(
  '/graphs/:id/groups',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title : undefined;
    if (!title) throw new ValidationError('title is required');
    const group = graphStore.createGroup(
      graphId,
      title,
      stringArray(body.nodeIds),
    );
    await graphStore.persistNow();
    res.status(201).json({ group });
  }),
);

api.patch(
  '/graphs/:id/groups/:groupId',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const groupId = String(req.params.groupId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    let title: string | undefined;
    let nodeIds: string[] | undefined;
    if (body.title !== undefined) {
      if (typeof body.title !== 'string') throw new ValidationError('title must be a string');
      title = body.title;
    }
    if (body.nodeIds !== undefined) {
      if (!Array.isArray(body.nodeIds)) throw new ValidationError('nodeIds must be an array');
      nodeIds = body.nodeIds.filter((v): v is string => typeof v === 'string');
    }
    if (title === undefined && nodeIds === undefined) {
      throw new ValidationError('Provide title and/or nodeIds to update');
    }
    const group = graphStore.updateGroup(graphId, groupId, { title, nodeIds });
    if (!group) throw new AppError('GROUP_NOT_FOUND', 'Group does not exist', 404);
    await graphStore.persistNow();
    res.json({ group });
  }),
);

api.delete(
  '/graphs/:id/groups/:groupId',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const groupId = String(req.params.groupId);
    if (!graphStore.deleteGroup(graphId, groupId)) {
      throw new AppError('GROUP_NOT_FOUND', 'Group does not exist', 404);
    }
    await graphStore.persistNow();
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------
api.get(
  '/search',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '').toLowerCase().trim();
    const graphId = typeof req.query.graphId === 'string' ? req.query.graphId : 'default';
    const g = graphStore.getGraph(graphIdFromParam(graphId));
    if (!q) return res.json({ nodes: [], edges: [] });

    const matchNode = (n: GraphNode) =>
      n.title.toLowerCase().includes(q) ||
      n.description.toLowerCase().includes(q) ||
      n.tags.some((t) => t.toLowerCase().includes(q));
    const matchEdge = (e: GraphEdge) =>
      (e.label ? e.label.toLowerCase().includes(q) : false) ||
      (nOf(g, e.from).title.toLowerCase().includes(q)) ||
      (nOf(g, e.to).title.toLowerCase().includes(q));

    res.json({
      nodes: g.nodes.filter(matchNode),
      edges: g.edges.filter(matchEdge),
    });
  }),
);

function nOf(g: { nodes: GraphNode[] }, id: string): GraphNode {
  return (
    g.nodes.find((n) => n.id === id) ?? {
      id,
      graphId: 'default',
      title: '',
      description: '',
      tags: [],
      x: 0,
      y: 0,
      createdAt: 0,
      updatedAt: 0,
    }
  );
}

// ---------------------------------------------------------------------
// History / snapshots
// ---------------------------------------------------------------------
api.get('/graphs/:id/history', optionalAuth, (req, res) => {
  const graphId = graphIdFromParam(req.params.id);
  res.json({ snapshots: graphStore.listSnapshots(graphId) });
});

api.post(
  '/graphs/:id/snapshots',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const snap = graphStore.createSnapshot(graphId, {
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      createdBy: (req as AuthedRequest).auth!.sub,
    });
    await graphStore.persistNow();
    res.status(201).json({ snapshot: snap });
  }),
);

api.post(
  '/graphs/:id/history/restore',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const snapshotId = String(body.snapshotId ?? '');
    // Before overwriting, snapshot the current state so restore is reversible.
    graphStore.createSnapshot(graphId, { reason: `auto-backup before restore ${snapshotId}`, createdBy: (req as AuthedRequest).auth!.sub });
    const restored = graphStore.restoreSnapshot(graphId, snapshotId);
    if (!restored) throw new NotFoundError('Snapshot not found');
    await graphStore.persistNow();
    // Restore bypasses the operation log, so it is invisible to peers. Push the
    // authoritative snapshot to every connected client in this graph's room so
    // collaborators converge on the restored state.
    realtimeBroadcastToGraph(graphId);
    res.json({ snapshot: restored });
  }),
);

// ---------------------------------------------------------------------
// Import / Export
// ---------------------------------------------------------------------
api.post(
  '/graphs/:id/export',
  requireAuth,
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${graphId}.json"`);
    res.json(graphStore.getGraph(graphId));
  }),
);

/**
 * Export nodes as CSV (rows: title,description,tags|pipe)
 * and label-aware edges (rows: from,to,label,directed).
 */
api.get(
  '/graphs/:id/export/csv',
  requireAuth,
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const g = graphStore.getGraph(graphId);
    const lines: string[] = ['kind,title,description,tags,from,to,label,directed'];
    for (const n of g.nodes) {
      lines.push(['node', csvField(n.title), csvField(n.description), csvField(n.tags.join('|')), '', '', '', ''].join(','));
    }
    for (const e of g.edges) {
      lines.push(['edge', '', '', '', csvField(e.from), csvField(e.to), csvField(e.label ?? ''), e.directed ? 'true' : 'false'].join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${graphId}.csv"`);
    res.send(lines.join('\n'));
  }),
);

api.post(
  '/graphs/:id/import/csv',
  requireRole('editor'),
  asyncHandler(async (req, res) => {
    const graphId = graphIdFromParam(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const csv = typeof body.csv === 'string' ? body.csv : '';
    if (!csv.trim()) throw new ValidationError('csv is required');

    let records: string[][];
    try {
      records = parseCsv(csv, { relax_column_count: true, skip_empty_lines: true });
    } catch {
      throw new ValidationError('Malformed CSV');
    }

    const summary = { nodes: 0, edges: 0, skipped: 0, errors: [] as string[], invalidEdges: 0 };
    const stagingNodes: GraphNode[] = [];
    const stagingEdges: { from: string; to: string; label?: string; directed: boolean }[] = [];

    for (let i = 0; i < records.length; i++) {
      const row = records[i].map((c) => c.trim());
      if (row.length === 0) continue;
      if (row[0].toLowerCase() === 'kind') continue; // header
      const kind = row[0].toLowerCase();
      if (kind === 'node') {
        const now = Date.now();
        // Auto-layout imported nodes in a grid so they never all stack at the
        // origin. A tiny hash of the title keeps the layout stable for the
        // same input file (deterministic re-import) while spreading nodes out.
        const nodeIdx = stagingNodes.length;
        const slot = Math.floor((loadHash(row[1] ?? '') + nodeIdx) % 50);
        stagingNodes.push({
          id: randomUUID(),
          graphId,
          title: row[1] || 'Untitled',
          description: row[2] ?? '',
          tags: (row[3] ?? '').split('|').map((t) => t.trim()).filter(Boolean).slice(0, 24),
          x: Math.round(40 + (slot % 10) * 200),
          y: Math.round(40 + Math.floor(slot / 10) * 140),
          createdAt: now,
          updatedAt: now,
        });
        summary.nodes++;
      } else if (kind === 'edge') {
        const from = row[4];
        const to = row[5];
        if (!from || !to) {
          summary.skipped++;
          summary.invalidEdges++;
          summary.errors.push(`Row ${i + 1}: invalid edge (missing endpoint)`);
          continue;
        }
        stagingEdges.push({
          from,
          to,
          label: row[6] || undefined,
          directed: (row[7] ?? 'true').toLowerCase() === 'true',
        });
        summary.edges++;
      } else {
        summary.skipped++;
        summary.errors.push(`Row ${i + 1}: unknown kind "${kind}"`);
      }
    }

    // Apply nodes first so edge endpoints can be validated.
    await graphStore.applyNodes(stagingNodes);
    // Build a map from import-row name/title to real node id where possible.
    // Edges reference node titles in CSV; try to resolve to ids.
    const g = graphStore.getGraph(graphId);
    for (const stub of stagingEdges) {
      const fromNode = g.nodes.find((n) => n.id === stub.from) ?? g.nodes.find((n) => n.title === stub.from);
      const toNode = g.nodes.find((n) => n.id === stub.to) ?? g.nodes.find((n) => n.title === stub.to);
      if (!fromNode || !toNode || fromNode.id === toNode.id) {
        summary.skipped++;
        summary.invalidEdges++;
        summary.errors.push(`Edge ${stub.from} -> ${stub.to} could not be resolved to existing nodes`);
        continue;
      }
      try {
        graphStore.addEdge({ graphId, from: fromNode.id, to: toNode.id, label: stub.label, directed: stub.directed });
      } catch {
        summary.skipped++;
        summary.invalidEdges++;
        summary.errors.push(`Edge ${fromNode.title} -> ${toNode.title} was not imported`);
      }
    }
    await graphStore.persistNow();

    res.json({
      ok: true,
      imported: { nodes: summary.nodes, edges: stagingEdges.length },
      created: { nodes: stagingNodes.length, edges: summary.edges - summary.skipped },
      skipped: summary.skipped,
      errors: summary.errors.slice(0, 100),
    });
  }),
);

// ---------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------
// All AI endpoints share a single config source so the runtime provider state
// reported by /ai/status is exactly what the feature endpoints use.
function aiConfig(env: Record<string, string | undefined> = process.env) {
  const apiKey = env.OPENROUTER_API_KEY || env.AI_API_KEY;
  // Auto-detect the provider endpoint from the key prefix so a wide range of
  // OpenAI-compatible keys "just work" (see providerDefaults below). An
  // explicit AI_BASE_URL / AI_CHAT_MODEL always wins over detection.
  const { baseUrl, model } = aiProviderDefaults(env);
  const fetchImpl = (env as { AI_FETCH?: typeof fetch }).AI_FETCH;
  const timeoutMs = Math.max(1000, Number(env.AI_TIMEOUT_MS || 8000) || 8000);
  return { apiKey, baseUrl, model, timeoutMs, fetchImpl };
}

function graphFromQuery(req: Request): GraphData {
  const graphId = typeof req.query.graphId === 'string' ? req.query.graphId : 'default';
  return graphStore.getGraph(graphIdFromParam(graphId));
}

api.get('/ai/status', (_req, res) => {
  const provider = resolveProvider();
  res.json({
    provider: provider.name,
    realAI: provider.isRealAI,
    enabled: provider.isRealAI,
    message: provider.isRealAI
      ? 'Real LLM provider configured and active.'
      : 'No OPENROUTER_API_KEY or AI_API_KEY configured — using local deterministic engine. Set OPENROUTER_API_KEY to enable OpenRouter AI.',
  });
});

api.post(
  '/ai/suggest',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as { nodeId?: string; title?: string; description?: string; tags?: string[] };
    const graph = graphFromQuery(req as Request);
    const provider = resolveProvider();
    const limit = Math.max(1, Math.min(20, Number(req.query.limit ?? 5) || 5));
    const suggestions = await provider.suggest(
      { nodeId: body.nodeId, title: body.title, description: body.description, tags: body.tags },
      graph,
      limit,
    );
    res.json({ provider: provider.name, realAI: provider.isRealAI, suggestions });
  }),
);

// Auto-tag an untagged node.
api.post(
  '/ai/tags',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as {
      nodeId?: string;
      title?: string;
      description?: string;
      tags?: string[];
    };
    const cfg = aiConfig();
    const existing = Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string') : [];
    const result = await autoTag(cfg, { title: body.title, description: body.description, tags: existing }, existing);
    res.json(result);
  }),
);

// Detect duplicate nodes within a graph.
api.get(
  '/ai/duplicates',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const graph = graphFromQuery(req as Request);
    const clusters = await findDuplicates(aiConfig(), graph);
    res.json({ clusters, count: clusters.length, realAI: Boolean(aiConfig().apiKey) });
  }),
);

// Suggest new relationships between nodes.
api.get(
  '/ai/relationships',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const graph = graphFromQuery(req as Request);
    const limit = Math.max(1, Math.min(20, Number(req.query.limit ?? 5) || 5));
    const suggestions = await suggestRelationships(aiConfig(), graph, limit);
    res.json({ suggestions, realAI: Boolean(aiConfig().apiKey) });
  }),
);

// Summarize the graph, or a single node's neighbourhood.
api.get(
  '/ai/summarize',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const graph = graphFromQuery(req as Request);
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : undefined;
    const result = await summarizeGraph(aiConfig(), graph, { nodeId });
    res.json(result);
  }),
);

// ---------------------------------------------------------------------
// CSV/JSON escape helper
// ---------------------------------------------------------------------
function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string').slice(0, 24);
}

/** Small deterministic string hash (FNV-1a) used for stable import auto-layout. */
function loadHash(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h % 2147483647);
}

function csvField(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function publicUser(u: User): PublicUser {
  const { passwordHash: _h, passwordSalt: _s, ...safe } = u;
  return safe;
}

// -- Error handling (must be registered after all routes) ---------------
api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    return sendError(res, err.status, err.code, err.message, err.details);
  }
  if (err instanceof SyntaxError) {
    return sendError(res, 400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
  // Unknown/internal error — never leak internals or stack traces.
  if (process.env.NODE_ENV !== 'test') {
    console.error('[api] unhandled error:', err);
  }
  return sendError(res, 500, 'INTERNAL', 'Internal server error');
});

} // end createApi

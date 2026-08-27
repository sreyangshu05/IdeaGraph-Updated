/**
 * Durable, restart-safe graph store.
 *
 * The store is backed by an atomic JSON file (DATA_DIR/graphs.json by
 * default) so graphs, users, history and the operation log survive a
 * process or deployment restart — no external database required.
 *
 * Writes are serialised and flushed atomically (write temp file → rename),
 * so a crash mid-write cannot corrupt the persisted state.
 */

import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  GraphData,
  GraphEdge,
  GraphGroup,
  GraphNode,
  GraphSnapshot,
  Operation,
  AccessRequest,
  User,
  hasRole,
} from '../types';
import { AppError, ValidationError } from './error';

interface PersistedState {
  version: number;
  graphs: Record<string, GraphData>;
  snapshots: Record<string, GraphSnapshot[]>;
  users: Record<string, User>;
  opLog: Record<string, Operation>;
  emailToUser: Record<string, string>; // email -> userId
  accessRequests: Record<string, AccessRequest>;
}

const initialState = (): PersistedState => ({
  version: 1,
  graphs: {},
  snapshots: {},
  users: {},
  opLog: {},
  emailToUser: {},
  accessRequests: {},
});

const MAX_NODES = 5000;
const MAX_EDGES = 20000;
const MAX_TAGS = 24;
const MAX_TAG_LENGTH = 40;
const MAX_TITLE_LENGTH = 120;
const MAX_DESC_LENGTH = 2000;

function cleanTag(t: unknown): string | null {
  if (typeof t !== 'string') return null;
  const tag = t.trim();
  if (!tag || tag.length > MAX_TAG_LENGTH) return null;
  return tag;
}

export class GraphStore {
  private state: PersistedState;
  private file: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'graphs.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.state = this.load();
  }

  private load(): PersistedState {
    try {
      if (!fs.existsSync(this.file)) return initialState();
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.version === 1) {
        return { ...initialState(), ...parsed };
      }
      return initialState();
    } catch {
      // Corrupt or unreadable file: start fresh rather than crash.
      // A copy of the corrupt file is preserved for recovery.
      this.preserveCorrupt();
      return initialState();
    }
  }

  private preserveCorrupt() {
    try {
      if (fs.existsSync(this.file)) {
        fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      }
    } catch {
      /* best effort */
    }
  }

  /** Serialise and persist to disk, guarding against concurrent writes. */
  private async persist(): Promise<void> {
    const payload = JSON.stringify(this.state, null, 2);
    this.writeQueue = this.writeQueue.then(() => {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, payload);
      fs.renameSync(tmp, this.file);
    });
    return this.writeQueue;
  }

  // ---------------------------------------------------------------------
  // Users / auth
  // ---------------------------------------------------------------------

  findUserByEmail(email: string): User | undefined {
    const normalized = email.trim().toLowerCase();
    const id = this.state.emailToUser[normalized];
    return id ? this.state.users[id] : undefined;
  }

  findUserById(id: string): User | undefined {
    return this.state.users[id];
  }

  async createUser(input: {
    email: string;
    passwordHash: string;
    passwordSalt: string;
    role: string;
    requestedAdmin?: boolean;
    id?: string; // optional explicit id (used by seed/test helpers)
  }): Promise<User> {
    const email = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ValidationError('Invalid email address', { email });
    }
    const existing = this.findUserByEmail(email);
    if (existing) {
      throw new AppError('EMAIL_TAKEN', 'An account with this email already exists', 409);
    }
    // Bootstrap: the configured administrator email is the only first account
    // that becomes admin. Without ADMIN_EMAIL, preserve local-dev bootstrap.
    let role: User['role'] = 'viewer';
    const firstAccount = !input.id && Object.keys(this.state.users).length === 0;
    const configuredAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    if (firstAccount && (!configuredAdminEmail || email === configuredAdminEmail)) {
      role = 'admin';
    } else if (hasRole(input.role as User['role'], 'viewer')) {
      role = (input.role as User['role']) || 'viewer';
    }
    const user: User = {
      id: input.id || randomUUID(),
      email,
      passwordHash: input.passwordHash,
      passwordSalt: input.passwordSalt,
      role,
      adminRequested: !firstAccount && input.requestedAdmin === true,
      createdAt: Date.now(),
    };
    this.state.users[user.id] = user;
    this.state.emailToUser[email] = user.id;
    await this.persist();
    return user;
  }

  async updateUserRole(userId: string, newRole: User['role']): Promise<User | undefined> {
    const user = this.state.users[userId];
    if (!user) return undefined;
    if (!hasRole(newRole, 'viewer')) throw new ValidationError('Invalid role');
    user.role = newRole;
    await this.persist();
    return user;
  }

  async upsertUser(user: User): Promise<User> {
    this.state.users[user.id] = user;
    this.state.emailToUser[user.email.trim().toLowerCase()] = user.id;
    await this.persist();
    return user;
  }

  listUsers(): User[] {
    return Object.values(this.state.users);
  }

  async createAccessRequest(userId: string, requestedRole: 'editor' | 'admin'): Promise<AccessRequest> {
    const existing = Object.values(this.state.accessRequests).find(
      (request) => request.userId === userId && request.status === 'pending',
    );
    if (existing) return existing;
    const request: AccessRequest = {
      id: randomUUID(),
      userId,
      requestedRole,
      status: 'pending',
      createdAt: Date.now(),
    };
    this.state.accessRequests[request.id] = request;
    await this.persist();
    return request;
  }

  listAccessRequests(status?: AccessRequest['status']): AccessRequest[] {
    return Object.values(this.state.accessRequests).filter((request) => !status || request.status === status);
  }

  async resolveAccessRequest(id: string, status: 'approved' | 'rejected'): Promise<AccessRequest | undefined> {
    const request = this.state.accessRequests[id];
    if (!request || request.status !== 'pending') return request;
    request.status = status;
    request.resolvedAt = Date.now();
    if (status === 'approved') {
      const user = this.state.users[request.userId];
      if (user) {
        user.role = request.requestedRole;
        user.adminRequested = false;
      }
    }
    await this.persist();
    return request;
  }

  // ---------------------------------------------------------------------
  // Graph domain
  // ---------------------------------------------------------------------

  getGraph(graphId: string): GraphData {
    return this.state.graphs[graphId] ?? { nodes: [], edges: [], groups: [] };
  }

  listGraphIds(): string[] {
    return Object.keys(this.state.graphs);
  }

  createGraph(graphId: string, initial?: Partial<GraphData>): GraphData {
    const g: GraphData = {
      nodes: initial?.nodes ?? [],
      edges: initial?.edges ?? [],
      groups: initial?.groups ?? [],
    };
    this.state.graphs[graphId] = g;
    this.state.snapshots[graphId] = this.state.snapshots[graphId] ?? [];
    return g;
  }

  // --- nodes -----------------------------------------------------------

  addNode(data: Partial<GraphNode> & { graphId: string }): GraphNode {
    const graph = this.state.graphs[data.graphId] ?? this.createGraph(data.graphId);
    if (graph.nodes.length >= MAX_NODES) {
      throw new AppError('GRAPH_LIMIT', `Graph is limited to ${MAX_NODES} nodes`, 400);
    }
    const id = data.id || randomUUID();
    const now = Date.now();
    const node: GraphNode = {
      id,
      graphId: data.graphId,
      title: this.coerceTitle(data.title),
      description: data.description ? String(data.description).slice(0, MAX_DESC_LENGTH) : '',
      tags: this.coerceTags(data.tags),
      x: Number.isFinite(data.x) ? Math.round(Number(data.x)) : 0,
      y: Number.isFinite(data.y) ? Math.round(Number(data.y)) : 0,
      createdBy: data.createdBy,
      updatedBy: data.createdBy || data.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    graph.nodes.push(node);
    return node;
  }

  updateNode(
    graphId: string,
    nodeId: string,
    updates: Partial<Pick<GraphNode, 'title' | 'description' | 'tags' | 'x' | 'y'>>,
    actorId?: string,
  ): GraphNode | undefined {
    const graph = this.state.graphs[graphId];
    const node = graph?.nodes.find((n) => n.id === nodeId);
    if (!node) return undefined;
    if (updates.title !== undefined) node.title = this.coerceTitle(updates.title);
    if (updates.description !== undefined) {
      node.description = String(updates.description).slice(0, MAX_DESC_LENGTH);
    }
    if (updates.tags !== undefined) node.tags = this.coerceTags(updates.tags);
    if (updates.x !== undefined && Number.isFinite(updates.x)) node.x = Math.round(Number(updates.x));
    if (updates.y !== undefined && Number.isFinite(updates.y)) node.y = Math.round(Number(updates.y));
    if (actorId) node.updatedBy = actorId;
    node.updatedAt = Date.now();
    return node;
  }

  getNode(graphId: string, nodeId: string): GraphNode | undefined {
    return this.state.graphs[graphId]?.nodes.find((n) => n.id === nodeId);
  }

  deleteNode(graphId: string, nodeId: string): boolean {
    const graph = this.state.graphs[graphId];
    if (!graph) return false;
    const before = graph.nodes.length;
    graph.nodes = graph.nodes.filter((n) => n.id !== nodeId);
    // Cascade-delete incident edges to prevent orphaned edges.
    graph.edges = graph.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
    // Remove from groups.
    for (const group of graph.groups) {
      group.nodeIds = group.nodeIds.filter((id) => id !== nodeId);
    }
    return graph.nodes.length !== before;
  }

  // --- edges -----------------------------------------------------------

  addEdge(data: Partial<GraphEdge> & { graphId: string; from: string; to: string }): GraphEdge {
    const graph = this.state.graphs[data.graphId];
    if (!graph) throw new AppError('GRAPH_NOT_FOUND', 'Graph does not exist', 404);
    if (graph.edges.length >= MAX_EDGES) {
      throw new AppError('GRAPH_LIMIT', `Graph is limited to ${MAX_EDGES} edges`, 400);
    }
    if (!graph.nodes.some((n) => n.id === data.from) || !graph.nodes.some((n) => n.id === data.to)) {
      throw new ValidationError('Edge endpoints must reference existing nodes', {
        from: data.from,
        to: data.to,
      });
    }
    if (data.from === data.to) {
      throw new ValidationError('Self-loops are not allowed');
    }
    const edge: GraphEdge = {
      id: data.id || randomUUID(),
      graphId: data.graphId,
      from: data.from,
      to: data.to,
      label: data.label ? String(data.label).slice(0, 120) : undefined,
      directed: data.directed !== undefined ? Boolean(data.directed) : true,
      weight: data.weight !== undefined && Number.isFinite(data.weight) ? Number(data.weight) : undefined,
      createdBy: data.createdBy,
      createdAt: Date.now(),
    };
    graph.edges.push(edge);
    return edge;
  }

  deleteEdge(graphId: string, edgeId: string): boolean {
    const graph = this.state.graphs[graphId];
    if (!graph) return false;
    const before = graph.edges.length;
    graph.edges = graph.edges.filter((e) => e.id !== edgeId);
    return graph.edges.length !== before;
  }

  /** Update editable fields on an existing edge. Returns the updated edge or null. */
  updateEdge(
    graphId: string,
    edgeId: string,
    updates: { label?: string | null; weight?: number | null; directed?: boolean },
    actorId?: string,
  ): GraphEdge | null {
    const graph = this.state.graphs[graphId];
    if (!graph) return null;
    const edge = graph.edges.find((e) => e.id === edgeId);
    if (!edge) return null;
    if (updates.label !== undefined) {
      // Empty string clears the label.
      edge.label = updates.label ? String(updates.label).slice(0, 120) : undefined;
    }
    if (updates.weight !== undefined) {
      edge.weight = updates.weight !== null && Number.isFinite(updates.weight) ? Number(updates.weight) : undefined;
    }
    if (updates.directed !== undefined) edge.directed = Boolean(updates.directed);
    edge.updatedBy = actorId;
    return edge;
  }

  // --- groups ----------------------------------------------------------

  createGroup(graphId: string, title: string, nodeIds: string[] = []): GraphGroup {
    const graph = this.state.graphs[graphId];
    if (!graph) throw new AppError('GRAPH_NOT_FOUND', 'Graph does not exist', 404);
    const now = Date.now();
    const group: GraphGroup = {
      id: randomUUID(),
      graphId,
      title: this.coerceTitle(title),
      nodeIds,
      createdAt: now,
      updatedAt: now,
    };
    graph.groups.push(group);
    return group;
  }

  /**
   * Update a group's title and/or membership. Returns the updated group, or
   * null if the group (or graph) does not exist.
   */
  updateGroup(
    graphId: string,
    groupId: string,
    updates: { title?: string; nodeIds?: string[] },
  ): GraphGroup | null {
    const graph = this.state.graphs[graphId];
    if (!graph) return null;
    const group = graph.groups.find((g) => g.id === groupId);
    if (!group) return null;
    if (updates.title !== undefined) group.title = this.coerceTitle(updates.title);
    if (updates.nodeIds !== undefined) {
      // Only reference nodes that actually exist in the graph.
      const valid = new Set(graph.nodes.map((n) => n.id));
      group.nodeIds = updates.nodeIds.filter((id) => valid.has(id));
    }
    group.updatedAt = Date.now();
    return group;
  }

  /** Remove a group. Returns true if it was deleted, false if not found. */
  deleteGroup(graphId: string, groupId: string): boolean {
    const graph = this.state.graphs[graphId];
    if (!graph) return false;
    const before = graph.groups.length;
    graph.groups = graph.groups.filter((g) => g.id !== groupId);
    return graph.groups.length !== before;
  }

  // ---------------------------------------------------------------------
  // History / snapshots
  // ---------------------------------------------------------------------

  listSnapshots(graphId: string): GraphSnapshot[] {
    return [...(this.state.snapshots[graphId] ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  }

  createSnapshot(graphId: string, meta?: { reason?: string; createdBy?: string }): GraphSnapshot {
    const snap: GraphSnapshot = {
      id: randomUUID(),
      graphId,
      createdAt: Date.now(),
      createdBy: meta?.createdBy,
      reason: meta?.reason,
      graph: this.deepCopy(this.getGraph(graphId)),
    };
    this.state.snapshots[graphId] = this.state.snapshots[graphId] ?? [];
    this.state.snapshots[graphId].push(snap);
    return snap;
  }

  restoreSnapshot(graphId: string, snapshotId: string): GraphSnapshot | undefined {
    const snapshot = this.state.snapshots[graphId]?.find((s) => s.id === snapshotId);
    if (!snapshot) return undefined;
    // Clone snapshot graph data so the stored snapshot is never mutated.
    const restored: GraphSnapshot = {
      ...snapshot,
      graph: this.deepCopy(snapshot.graph),
    };
    this.state.graphs[graphId] = this.deepCopy(snapshot.graph);
    return restored;
  }

  // ---------------------------------------------------------------------
  // Operation log (idempotency)
  // ---------------------------------------------------------------------

  /** Returns true if the op is new and was recorded; false if duplicate. */
  recordOperation(op: Operation): { accepted: boolean; duplicate: boolean } {
    if (this.state.opLog[op.opId]) return { accepted: false, duplicate: true };
    this.state.opLog[op.opId] = op;
    return { accepted: true, duplicate: false };
  }

  hasOperation(opId: string): boolean {
    return Boolean(this.state.opLog[opId]);
  }

  // ---------------------------------------------------------------------
  // Bulk operations (import)
  // ---------------------------------------------------------------------

  /** Insert validated import records in one transaction-like write. */
  async applyNodes(nodes: GraphNode[]) {
    if (!nodes.length) return;
    const byGraph: Record<string, GraphNode[]> = {};
    for (const n of nodes) (byGraph[n.graphId] = byGraph[n.graphId] ?? []).push(n);
    for (const [gid, list] of Object.entries(byGraph)) {
      const graph = this.state.graphs[gid] ?? this.createGraph(gid);
      graph.nodes.push(...list);
    }
    await this.persist();
  }

  async persistNow(): Promise<void> {
    await this.persist();
  }

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------

  private coerceTitle(value: unknown): string {
    const title = value === undefined || value === null ? '' : String(value).trim();
    if (!title) return 'Untitled';
    return title.slice(0, MAX_TITLE_LENGTH);
  }

  private coerceTags(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const raw of value) {
      const t = cleanTag(raw);
      if (t && !seen.has(t.toLowerCase())) {
        seen.add(t.toLowerCase());
        tags.push(t);
      }
      if (tags.length >= MAX_TAGS) break;
    }
    return tags;
  }

  private deepCopy<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

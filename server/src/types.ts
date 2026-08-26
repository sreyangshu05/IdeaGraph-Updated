/**
 * Canonical domain model for IdeaGraph.
 *
 * This is the single source of truth for the data model shared by the
 * server store, the realtime protocol and the REST API.
 */

export type Role = 'viewer' | 'editor' | 'admin';

/** Permissions available to each role. */
export const ROLE_ORDER: Role[] = ['viewer', 'editor', 'admin'];

/** Whether `role` has at least the privileges of `minimum`. */
export function hasRole(role: Role, minimum: Role): boolean {
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(minimum);
}

/** A persisted application user (password never serialized in responses). */
export interface User {
  id: string;
  email: string;
  /** Salted, hashed password (scrypt). Never returned to clients. */
  passwordHash: string;
  passwordSalt: string;
  role: Role;
  adminRequested?: boolean;
  createdAt: number;
}

/** The public shape of a user (safe to send to clients). */
export type PublicUser = Omit<User, 'passwordHash' | 'passwordSalt'>;

export type AccessRequestStatus = 'pending' | 'approved' | 'rejected';

export interface AccessRequest {
  id: string;
  userId: string;
  requestedRole: 'editor' | 'admin';
  status: AccessRequestStatus;
  createdAt: number;
  resolvedAt?: number;
}

export interface GraphNode {
  id: string;
  graphId: string;
  title: string;
  description: string;
  tags: string[];
  x: number;
  y: number;
  createdBy?: string;
  updatedBy?: string;
  createdAt: number;
  updatedAt: number;
}

export interface GraphEdge {
  id: string;
  graphId: string;
  from: string;
  to: string;
  label?: string;
  directed: boolean;
  weight?: number;
  createdBy?: string;
  updatedBy?: string;
  createdAt: number;
}

export interface GraphGroup {
  id: string;
  graphId: string;
  title: string;
  nodeIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface GraphSnapshot {
  id: string;
  graphId: string;
  createdAt: number;
  createdBy?: string;
  reason?: string;
  graph: {
    nodes: GraphNode[];
    edges: GraphEdge[];
    groups: GraphGroup[];
  };
}

/** A deterministic, idempotent collaborative operation. */
export interface Operation<TPayload = unknown> {
  /** clientId:sequence — global identifier used for idempotency. */
  opId: string;
  graphId: string;
  type: string;
  /** client or server ms timestamp. */
  timestamp: number;
  actorId?: string;
  payload: TPayload;
}

export interface SuggestRequest {
  nodeId?: string;
  title?: string;
  description?: string;
  tags?: string[];
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: GraphGroup[];
}

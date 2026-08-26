/** Shared client-side types mirroring the canonical server model. */

export type Role = 'viewer' | 'editor' | 'admin';

export interface User {
  id: string;
  email: string;
  role: Role;
  adminRequested?: boolean;
  createdAt: number;
}

export interface AccessRequest {
  id: string;
  userId: string;
  requestedRole: 'editor' | 'admin';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  resolvedAt?: number;
  user: User | null;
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

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: GraphGroup[];
}

export interface Snapshot {
  id: string;
  graphId: string;
  createdAt: number;
  reason?: string;
  createdBy?: string;
}

export interface Suggestion {
  node: GraphNode;
  reason: string;
  score: number;
}

export interface AuthResponse {
  user: User;
  token: string;
}

export interface ImportReport {
  ok: boolean;
  imported: { nodes: number; edges: number };
  created: { nodes: number; edges: number };
  skipped: number;
  errors: string[];
}

export interface SearchResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface ApiError {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

export interface Op {
  opId: string;
  graphId: string;
  type: string;
  timestamp: number;
  payload: Record<string, unknown>;
}

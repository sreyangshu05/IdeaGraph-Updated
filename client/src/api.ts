/**
 * Typed REST API client. Reads the JWT from the auth store and produces
 * consistent, structured errors for the UI to render.
 */

import { getToken, clearSession } from './auth';
import {
  AuthResponse,
  Graph,
  GraphEdge,
  GraphGroup,
  GraphNode,
  ImportReport,
  SearchResult,
  Snapshot,
  Suggestion,
  User,
  ApiError,
  AccessRequest,
} from './types';

const SERVER_URL = import.meta.env.VITE_SERVER_URL || (import.meta.env.DEV ? 'http://localhost:4000' : '');
const API_BASE = import.meta.env.VITE_API_BASE || (SERVER_URL ? `${SERVER_URL.replace(/\/$/, '')}/api` : '/api');

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  constructor(message: string, code: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

type Query = Record<string, string | number | undefined>;

export function qs(query?: Query): string {
  if (!query) return '';
  const parts = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  } catch {
    throw new ApiClientError('Network error — is the server running?', 'NETWORK', 0);
  }

  if (res.status === 401) {
    // Token expired/invalid → clear session so the app shows the login view.
    clearSession();
    throw new ApiClientError('Your session expired. Please sign in again.', 'UNAUTHORIZED', 401);
  }

  if (!res.ok) {
    let body: ApiError | null = null;
    try {
      body = (await res.json()) as ApiError;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiClientError(
      body?.error?.message ?? `Request failed (${res.status})`,
      body?.error?.code ?? 'ERROR',
      res.status,
      body?.error?.details,
    );
  }
  return (await res.json()) as T;
}

/** Public (no token) JSON request — used only for login/register before a token exists. */
async function publicRequest<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const b = (await res.json()) as ApiError;
      msg = b.error?.message ?? msg;
    } catch { /* ignore */ }
    throw new ApiClientError(msg, 'ERROR', res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  // Auth
  register: (email: string, password: string, requestAdmin = false) =>
    publicRequest<AuthResponse>('/auth/register', { email, password, requestAdmin }),
  login: (email: string, password: string) => publicRequest<AuthResponse>('/auth/login', { email, password }),
  me: () => request<{ user: User }>('/auth/me'),

  // Graph
  getGraph: (graphId: string) => request<{ id: string; graph: Graph }>(`/graphs/${encodeURIComponent(graphId)}`),
  createGraph: (id?: string) =>
    request<{ id: string; graph: Graph }>('/graphs', { method: 'POST', body: JSON.stringify({ id }) }),
  listGraphs: () => request<{ graphs: { id: string; graph: Graph }[] }>('/graphs'),
  accessRequests: () => request<{ requests: AccessRequest[] }>('/access-requests'),
  requestAccess: (role: 'editor' | 'admin') =>
    request<{ request: AccessRequest }>('/access-requests', { method: 'POST', body: JSON.stringify({ role }) }),
  resolveAccessRequest: (id: string, status: 'approved' | 'rejected') =>
    request<{ request: AccessRequest }>(`/access-requests/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  // Nodes
  createNode: (graphId: string, data: Partial<GraphNode>) =>
    request<{ node: GraphNode }>(`/graphs/${encodeURIComponent(graphId)}/nodes`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateNode: (graphId: string, nodeId: string, data: Partial<Pick<GraphNode, 'title' | 'description' | 'tags' | 'x' | 'y'>>) =>
    request<{ node: GraphNode }>(`/graphs/${encodeURIComponent(graphId)}/nodes/${encodeURIComponent(nodeId)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteNode: (graphId: string, nodeId: string) =>
    request<{ ok: boolean }>(`/graphs/${encodeURIComponent(graphId)}/nodes/${encodeURIComponent(nodeId)}`, {
      method: 'DELETE',
    }),

  // Edges
  createEdge: (graphId: string, data: { from: string; to: string; label?: string; directed?: boolean; weight?: number }) =>
    request<{ edge: GraphEdge }>(`/graphs/${encodeURIComponent(graphId)}/edges`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  deleteEdge: (graphId: string, edgeId: string) =>
    request<{ ok: boolean }>(`/graphs/${encodeURIComponent(graphId)}/edges/${encodeURIComponent(edgeId)}`, {
      method: 'DELETE',
    }),

  // Groups
  createGroup: (graphId: string, title: string, nodeIds?: string[]) =>
    request<{ group: GraphGroup }>(`/graphs/${encodeURIComponent(graphId)}/groups`, {
      method: 'POST',
      body: JSON.stringify({ title, nodeIds: nodeIds ?? [] }),
    }),
  updateGroup: (graphId: string, groupId: string, updates: { title?: string; nodeIds?: string[] }) =>
    request<{ group: GraphGroup }>(`/graphs/${encodeURIComponent(graphId)}/groups/${encodeURIComponent(groupId)}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    }),
  deleteGroup: (graphId: string, groupId: string) =>
    request<{ ok: boolean }>(`/graphs/${encodeURIComponent(graphId)}/groups/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
    }),

  // History
  history: (graphId: string) => request<{ snapshots: Snapshot[] }>(`/graphs/${encodeURIComponent(graphId)}/history`),
  createSnapshot: (graphId: string, reason?: string) =>
    request<{ snapshot: Snapshot }>(`/graphs/${encodeURIComponent(graphId)}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  restoreSnapshot: (graphId: string, snapshotId: string) =>
    request<{ snapshot: Snapshot }>(`/graphs/${encodeURIComponent(graphId)}/history/restore`, {
      method: 'POST',
      body: JSON.stringify({ snapshotId }),
    }),

  // Search
  search: (query: string, graphId: string) =>
    request<SearchResult>(`/search${qs({ q: query, graphId })}`),

  // AI
  aiStatus: () => request<{ provider: string; realAI: boolean; enabled: boolean; message: string }>('/ai/status'),
  suggest: (graphId: string, input: { nodeId?: string; title?: string; description?: string; tags?: string[] }, limit = 5) =>
    request<{ provider: string; realAI: boolean; suggestions: Suggestion[] }>(
      `/ai/suggest${qs({ graphId, limit })}`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  autoTag: (input: { title?: string; description?: string; tags?: string[] }) =>
    request<{ tags: string[]; provider: 'ai' | 'local' }>('/ai/tags', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  duplicates: (graphId: string) =>
    request<{ clusters: { nodeIds: string[]; reason: string }[]; count: number; realAI: boolean }>(
      `/ai/duplicates${qs({ graphId })}`,
    ),
  relationships: (graphId: string, limit = 5) =>
    request<{ suggestions: { from: string; to: string; label: string; reason: string; score: number; direction: string }[]; realAI: boolean }>(
      `/ai/relationships${qs({ graphId, limit })}`,
    ),
  summarize: (graphId: string, nodeId?: string) =>
    request<{ summary: string; provider: 'ai' | 'local' }>(`/ai/summarize${qs({ graphId, nodeId })}`),

  // Import / Export
  exportGraph: (graphId: string) => request<Graph>(`/graphs/${encodeURIComponent(graphId)}/export`, { method: 'POST' }),
  exportCsv: async (graphId: string): Promise<string> => {
    const token = getToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/graphs/${encodeURIComponent(graphId)}/export/csv`, { headers });
    } catch {
      throw new ApiClientError('Network error — is the server running?', 'NETWORK', 0);
    }
    if (res.status === 401) {
      clearSession();
      throw new ApiClientError('Your session expired. Please sign in again.', 'UNAUTHORIZED', 401);
    }
    if (!res.ok) {
      throw new ApiClientError(`Request failed (${res.status})`, 'ERROR', res.status);
    }
    return res.text();
  },
  importCsv: (graphId: string, csv: string) =>
    request<ImportReport>(`/graphs/${encodeURIComponent(graphId)}/import/csv`, {
      method: 'POST',
      body: JSON.stringify({ csv }),
    }),
};

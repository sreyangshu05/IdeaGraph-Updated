/**
 * Client-side auth session: stores the signed JWT and the current user's
 * identity/role in localStorage, and exposes a tiny subscription so the UI
 * can react to login/logout.
 *
 * The token is only ever placed in an Authorization: Bearer header by the
 * API client / realtime client — it is never embedded in unsigned claims.
 */

import { Role, User } from './types';

const TOKEN_KEY = 'ideagraph.token';
const USER_KEY = 'ideagraph.user';

type Listener = () => void;
const listeners = new Set<Listener>();

export function subscribeAuth(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  for (const fn of listeners) fn();
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function getUser(): User | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function getRole(): Role {
  return getUser()?.role ?? 'viewer';
}

/** True if the current role may mutate the graph. */
export function canEdit(): boolean {
  const role = getRole();
  return role === 'editor' || role === 'admin';
}

export function setSession(token: string, user: User): void {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  notify();
}

export function replaceStoredUser(user: User): void {
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  notify();
}

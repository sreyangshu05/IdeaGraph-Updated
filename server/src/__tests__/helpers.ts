/**
 * Shared test helpers: isolated store + app + signed-token factory.
 *
 * Each test boots a store rooted at a fresh temp directory so suites are
 * hermetic, deterministic and never touch the real ./data directory.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import { GraphStore } from '../store/graphStore';
import { createApi } from '../routes';
import { signToken, setAuthStore } from '../auth';
import { Role } from '../types';

/** Ensure a deterministic JWT secret for tests. */
export function ensureTestSecret(): void {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-at-least-8-chars';
}

/** Create a store rooted at a fresh temp directory. */
export function makeStore(): { store: GraphStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ideagraph-test-'));
  const store = new GraphStore(dir);
  return { store, dir };
}

/**
 * Build a minimal express app wired to the given store, and point the
 * auth layer at the same store so live-role resolution is consistent.
 */
export function makeApp(store: GraphStore) {
  setAuthStore(store);
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api', createApi(store));
  return app;
}

/**
 * Create (or return) a user in the store and return a signed token for them.
 * The password hash is a placeholder — these users are only used to obtain
 * real signed JWTs that resolve through live-role authorization.
 */
export function tokenFor(store: GraphStore, userId: string, role: Role = 'editor'): string {
  ensureTestSecret();
  if (!store.findUserById(userId)) {
    void store.createUser({
      id: userId,
      email: `${sanitizeEmail(userId)}@ideagraph.test`,
      passwordHash: 'test-hash',
      passwordSalt: 'test-salt',
      role,
    });
  }
  return signToken(userId, role);
}

function sanitizeEmail(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^_+|_+$/g, '') || 'user';
}

/** Create a user via the store directly (fast path for tests). */
export async function createUser(store: GraphStore, email: string, role: Role = 'editor') {
  const { hashPassword } = await import('../auth/password');
  const { hash, salt } = await hashPassword('password123');
  return store.createUser({ email, passwordHash: hash, passwordSalt: salt, role });
}

export function cleanup(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

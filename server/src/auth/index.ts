/**
 * Authentication & authorization.
 *
 * Real signed JWTs (HS256) are issued on login/register and verified on
 * every request. Roles and user identity are validated server-side from
 * the verified token payload — clients cannot fabricate a role.
 *
 * Token structure (signed, not forged-able):
 *   { sub: userId, role: Role, iat, exp }
 */

import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { Role } from '../types';
import { GraphStore } from '../store/graphStore';
import { graphStore } from './storeProvider';
import { ForbiddenError, UnauthorizedError } from '../store/error';

export interface AuthToken {
  sub: string;
  role: Role;
  iat?: number;
  exp?: number;
}

/** Store used to resolve a user's *live* role for authorization. */
let authStore: GraphStore = graphStore;
export function setAuthStore(store: GraphStore): void {
  authStore = store;
}

export interface AuthedRequest extends Request {
  auth?: AuthToken;
  id?: string;
}

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 8) {
    throw new Error('JWT_SECRET must be set to a value of at least 8 characters');
  }
  return secret;
}

/** Expiry in seconds; overridable via env for tests. */
function tokenTtlSeconds(): number {
  const ttl = Number(process.env.JWT_TTL_SECONDS);
  return Number.isFinite(ttl) && ttl > 0 ? ttl : 7 * 24 * 60 * 60; // default 7 days
}

export function signToken(userId: string, role: Role): string {
  const payload: AuthToken = { sub: userId, role };
  return jwt.sign(payload, getSecret(), { expiresIn: tokenTtlSeconds() });
}

/** Verification tolerant to invalid/expired/malformed tokens. */
export function verifyToken(token: string): AuthToken | null {
  try {
    const decoded = jwt.verify(token, getSecret()) as AuthToken;
    if (!decoded.sub || !decoded.role) return null;
    return decoded;
  } catch {
    return null;
  }
}

/** Parse an Authorization: Bearer <token> header. */
export function bearerToken(header?: string): string | null {
  if (!header) return null;
  const parts = header.split(' ');
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  return parts[1];
}

/**
 * Resolve the token to an authenticated subject, checking the user still
 * exists and has not had their privileges revoked. Returns the token with
 * the *live* role from the store so role changes take effect immediately.
 */
function resolveLive(decoded: AuthToken): AuthToken {
  const user = authStore.findUserById(decoded.sub);
  // If the account no longer exists, the token is invalid.
  if (!user) throw new UnauthorizedError('Account no longer exists');
  return { ...decoded, role: user.role };
}

/** Require a valid, signed token. Sets req.auth. */
export function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const token = bearerToken(req.headers.authorization);
  const decoded = token ? verifyToken(token) : null;
  if (!decoded) {
    throw new UnauthorizedError('Authentication required');
  }
  req.auth = resolveLive(decoded);
  next();
}

/** Require a valid token AND at least `minRole` privileges. */
export function requireRole(minRole: Role) {
  return (req: AuthedRequest, _res: Response, next: NextFunction) => {
    const token = bearerToken(req.headers.authorization);
    const decoded = token ? verifyToken(token) : null;
    if (!decoded) {
      throw new UnauthorizedError('Authentication required');
    }
    const live = resolveLive(decoded);
    if (!hasRoleAtLeast(live.role, minRole)) {
      throw new ForbiddenError(`Requires ${minRole} role or higher`);
    }
    req.auth = live;
    next();
  };
}

function hasRoleAtLeast(role: Role, minimum: Role): boolean {
  const order: Role[] = ['viewer', 'editor', 'admin'];
  return order.indexOf(role) >= order.indexOf(minimum);
}

/**
 * Optional auth: fills req.auth when a valid token is present, otherwise
 * proceeds as anonymous. Used for read-only public endpoints.
 */
export function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const token = bearerToken(req.headers.authorization);
  const decoded = token ? verifyToken(token) : null;
  if (decoded) req.auth = decoded;
  next();
}

/** Authn for WebSocket handshake: returns AuthToken or null for the given token string. */
export function verifyWsToken(token: string | null): AuthToken | null {
  if (!token) return null;
  return verifyToken(token);
}

export { graphStore };

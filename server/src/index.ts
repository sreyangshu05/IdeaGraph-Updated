/**
 * IdeaGraph server entrypoint.
 *
 * Wires the HTTP API, WebSocket realtime layer and optional static
 * client serving, then starts listening. Structured startup logs and a
 * health/readiness endpoint make the service observable.
 */

import express from 'express';
import http from 'http';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { api, setRealtimeBroadcastToGraph } from './routes';
import { setupRealtime } from './realtime';
import { resolveDataDir, graphStore } from './auth/storeProvider';
import { resolveProvider } from './ai/provider';
import { hashPassword } from './auth/password';

// Load environment from .env. The documented location for config is the
// repo-root .env (see README: `cp .env.example .env` at the repo root), but
// npm runs the server with cwd=server/, so we load BOTH the repo-root .env
// and a server-local .env (the latter wins on conflicts). This keeps `npm
// run start:server` picking up AI_API_KEY/JWT_SECRET exactly as documented.
const repoRoot = path.resolve(__dirname, '..', '..');
dotenv.config({ path: path.join(repoRoot, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// Dev convenience: if JWT_SECRET is missing, generate a random one so the
// server works out-of-box without a .env file. LOUD warning — this must
// never be relied on in production (tokens won't survive a restart).
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 8) {
  process.env.JWT_SECRET = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  console.warn('\n[ideagraph] ⚠️  JWT_SECRET not set — generated a random dev secret.');
  console.warn('[ideagraph] ⚠️  Tokens will NOT survive a server restart. Set JWT_SECRET in .env for production.\n');
}

const app = express();

const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
  : ['http://localhost:3000', 'http://localhost:5173'];

app.use(
  cors({
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
  }),
);

app.use(express.json({ limit: '4mb' }));

// Request id + request logging (structured-ish, proportional to project).
app.use((req, res, next) => {
  const id = (req as express.Request & { id?: string }).id ?? undefined;
  res.setHeader('X-Request-Id', id ?? '');
  next();
});

// Security headers for API responses.
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use('/api', api);

// Health & readiness.
app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'ideagraph', uptime: Math.round(process.uptime()) });
});
app.get('/ready', (_req, res) => {
  const dbOk = fileWritable(resolveDataDir());
  res.status(dbOk ? 200 : 503).json({ ok: dbOk, dataDir: resolveDataDir() });
});

// Serve the built client if present (production deployment).
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
}

const port = Number(process.env.PORT || 4000);
const server = http.createServer(app);
const io = setupRealtime(server);

// REST-only mutations that bypass the op log (snapshot restore) push the
// authoritative snapshot to every client in the affected graph's room so
// collaborators converge collaboratively.
setRealtimeBroadcastToGraph((graphId: string) => {
  io.to(`graph:${graphId}`).emit('graph:load', { graphId, graph: graphStore.getGraph(graphId) });
});

// Ensure a default graph + initial snapshot exist so history is never empty.
if (graphStore.listGraphIds().length === 0) {
  const gid = process.env.DEFAULT_GRAPH_ID || 'default';
  graphStore.createGraph(gid);
  graphStore.createSnapshot(gid, { reason: 'initial' });
}

// Seed a stable admin account on first boot so local dev always has a known
// login even if .env is missing. Existing users are never modified.
void ensureBootstrapAdmin();

server.listen(port, () => {
  void graphStore.persistNow();
  const provider = resolveProvider();
  console.log(`[ideagraph] server listening on http://localhost:${port}`);
  console.log(`[ideagraph] data dir: ${resolveDataDir()}`);
  console.log(`[ideagraph] realtime: socket.io enabled`);
  console.log(`[ideagraph] auth: JWT ${process.env.JWT_SECRET ? 'configured' : 'MISSING (use .env)'}`);
  console.log(`[ideagraph] ai provider: ${provider.name}`);
});

function fileWritable(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.probe');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export { app, server, io };

async function ensureBootstrapAdmin(): Promise<void> {
  const email = (process.env.ADMIN_EMAIL || 'admin@example.com').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'ideagraph12345@';
  const { hash, salt } = await hashPassword(password);
  const existing = graphStore.findUserByEmail(email);
  if (existing) {
    await graphStore.upsertUser({
      ...existing,
      email,
      passwordHash: hash,
      passwordSalt: salt,
      role: 'admin',
    });
  } else {
    await graphStore.upsertUser({
      id: crypto.randomUUID(),
      email,
      passwordHash: hash,
      passwordSalt: salt,
      role: 'admin',
      createdAt: Date.now(),
    });
  }
  await graphStore.persistNow();
  console.log(`[ideagraph] seeded bootstrap admin account: ${email}`);
}

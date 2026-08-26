# IdeaGraph

A realtime collaborative knowledge-graph canvas. Map ideas, connect thoughts,
and work together live — with durable persistence, real authentication, and a
role-based permission model.

For portfolio-ready technical documentation and resume material, see the
[documentation hub](docs/README.md).

This repo is a production-hardening rewrite of the original IdeaGraph MVP.
It consolidates the previous **three-way fragmentation** (a canonical
`server/`+`client/` plus a legacy `backend/`+`frontend/`) into **one coherent
architecture**: a REST + WebSocket server in `server/` and a React canvas
client in `client/`. The legacy split and its different wire protocol are gone.

---

## Table of contents

1. [Feature highlights](#feature-highlights)
2. [Architecture](#architecture)
3. [Quick start](#quick-start)
4. [Configuration](#configuration)
5. [Security model](#security-model)
6. [Realtime & offline collaboration](#realtime--offline-collaboration)
7. [Data persistence](#data-persistence)
8. [API reference](#api-reference)
9. [AI suggestions](#ai-suggestions)
10. [Tests](#tests)
11. [Production notes](#production-notes)
12. [Project layout](#project-layout)
13. [Known limitations](#known-limitations)

---

## Feature highlights

- **Real auth** — register/login with scrypt-hashed passwords and signed JWTs.
  No dev shims, no forged tokens.
- **Role-based access** — `viewer` (read-only), `editor` (edit), `admin`
  (manage users). Roles are resolved live from the store on every request, so
  demotions and account deletions take effect immediately.
- **Durable persistence** — graphs, users, snapshots and the operation log are
  stored in JSON files under `DATA_DIR` with atomic writes and restart-safe
  recovery. No external database required.
- **Realtime collaboration** — WebSocket (Socket.io) rooms scoped per graph,
  JWT-authenticated, with op acknowledgements and duplicate-suppression.
- **Offline-safe** — edits made while disconnected are queued locally and only
  cleared after the server acknowledges them. No silent data loss.
- **Graph canvas** — nodes *and* edges, pan/zoom/fit, drag-to-move, drag-to-link,
  multi-select, search, and tag filtering. Keyboard driven.
- **Version history** — named snapshots on demand; restore is reversible
  (a backup snapshot is taken before any restore).
- **Import / Export** — JSON export, CSV import.
- **AI suggestions** — works offline with a deterministic local engine; an
  optional openai-compatible provider can be enabled.
- **Accessible & responsive** — visible focus rings, reduced-motion support,
  keyboard navigation, and an inspector that becomes a bottom sheet on mobile.

## Architecture

```
browser (React client, Vite)
   │   REST  /api/*            (fetch, JWT bearer)
   │   WS    /socket.io        (Socket.io, JWT handshake)
   ▼
server (Express + Socket.io)
   ├─ auth      JWT sign/verify, requireAuth/requireRole, live role resolution
   ├─ store     GraphStore — durable JSON store (graph, users, snapshots, op-log)
   ├─ routes    REST factory `createApi(store)` — auth, users, graphs, CRUD,
   │            history, search, AI, import/export
   ├─ realtime  `setupRealtime(server, store?)` — graph-scoped rooms,
   │            op acks, idempotent apply, role-gated mutations
   └─ ai        SuggestionProvider — deterministic (default) + openai-compat
client (React + Zustand + Socket.io-client)
   ├─ api.ts        typed REST client (JWT bearer, structured errors)
   ├─ realtime.ts   socket lifecycle, offline queue replay, status
   ├─ offlineQueue  ack-based localStorage queue
   ├─ state/store   graph state, selection, search/filter
   └─ ui/           Login, Toolbar, Canvas, Inspector, StatusPill
```

The graph model lives in `server/src/types.ts` and is mirrored in
`client/src/types.ts`:

- **GraphNode** — `id`, `graphId`, `title`, `description`, `tags[]`, `x`, `y`,
  created/updated metadata.
- **GraphEdge** — `id`, `graphId`, `from`, `to`, optional `label`, `weight`,
  `directed`.
- **GraphGroup** — `id`, `graphId`, `title`, `nodeIds[]` (UI/curation).

## Quick start

Requires **Node 18+** (or **Bun 1.1+**). The repo is an npm workspace.

```bash
# 1. Install dependencies (from the repo root)
npm install            # or: bun install

# 2. Configure environment
cp .env.example .env   # then set JWT_SECRET, CORS_ORIGIN, DATA_DIR

# 3. Run the server (REST + WebSocket on :4000)
npm run start:server   # server/src/index.ts

# 4. Run the client dev server (Vite on :3000, proxies /api + /socket.io)
npm run start:client
```

Open http://localhost:3000 and register an account.

> **First account rule:** the very first account created on a fresh deployment
> becomes `admin`. Every subsequent account starts as `viewer` until an admin
> promotes it. This guarantees a working promotion path with no way for anyone
> to self-escalate.

### Production build

```bash
npm run build          # tsc server build + vite client build
```

The server serves the built client (`client/dist`) when it exists, so a
single process can host both the API and the static site.

## Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `4000` | HTTP + WebSocket port |
| `DATA_DIR` | `./data` | Where JSON persistence lives |
| `JWT_SECRET` | *(required)* | HS256 signing secret. `openssl rand -hex 32` |
| `JWT_TTL_SECONDS` | `604800` | Token lifetime (7 days) |
| `CORS_ORIGIN` | localhost dev | Comma-separated allowed browser origins |
| `DEFAULT_GRAPH_ID` | `default` | Graph created at startup if the store is empty |
| `AI_PROVIDER` | `auto` | `auto` / `openrouter` / `openai` / `openai_compat` |
| `OPENROUTER_API_KEY` | — | Preferred OpenRouter key; enables Nemotron suggestions |
| `AI_API_KEY` | — | Generic compatible-provider key; enables REAL AI when set |
| `AI_BASE_URL` | OpenAI | Override endpoint (DeepSeek, Groq, Azure…); auto-detected from key prefix otherwise |
| `AI_CHAT_MODEL` | `gpt-4o-mini` | Model to call (e.g. `openai/gpt-4o-mini` on OpenRouter) |
| `AI_BASE_URL` | — | Base URL for an openai-compatible endpoint |
| `AI_CHAT_MODEL` | — | Model name to call |

Never commit `.env`. It is gitignored.

## Security model

- **Passwords** — hashed with scrypt (16-byte salt, constant-time compare).
  Plaintext is never stored or returned (`/auth/me`, register/login responses
  omit hash/salt).
- **Auth** — signed HS256 JWTs (expiry enforced). The server resolves the
  user's *current* role from the store on every request, not just the token
  claim, so a role change or account deletion applies at once.
- **Registration is least-privilege** — a client-supplied `role` body field is
  ignored. New accounts are `viewer`. (Previously this was a privilege-
  escalation bug; it is fixed and covered by tests.)
- **RBAC** — writes (node/edge/group CRUD, import, restore) require `editor+`.
  User management requires `admin`. `viewer` is read-only.
- **Reads are open** by default (`optionalAuth`) so a shared deployment can be
  viewed without an account. For private graphs, change read routes from
  `optionalAuth` to `requireAuth`.
- **WebSocket** — connections are authenticated with the same JWT in the
  handshake. Operations are scoped to one graph room; cross-graph and
  reserved op-ids are rejected. Only `editor+` may send mutating operations.
- **Hardened responses** — structured JSON errors, no stack traces leaked.
  Login does not reveal whether an email exists (no user enumeration).
- **CORS** — explicit allowlist (no wildcard).

> **⚠️ External secret rotation — IMPORTANT.** The original repository had a
> committed `.env` containing what appeared to be real Neo4j and Postgres
> passwords, along with `node_modules` and a video file. Those files were
> purged from **local** git history via history rewrite (tracked files
> 15,224 → 49). **If you have pushed this repository to a remote (e.g.
> GitHub), the secrets are still in the remote history and must be rotated.**

## Realtime & offline collaboration

The server treats the client as untrusted: every mutating operation is
validated and applied server-side against the durable store, then:

1. the sender receives an **`op_ack`**,
2. all other clients in the same graph receive a **`broadcast_op`**.

**Conflict strategy (documented, pragmatic — no OT/rich edits):**

- Every op carries a globally-unique `opId`. The server records applied ops in
  an append-only log and rejects duplicates (`op_ack.duplicate`).
- Adds/deletes are idempotent, keyed by resource id.
- Field updates are **last-write-wins**, applied in server-acceptance order.
- Operations are scoped to a single graph and validated against current state
  (bad endpoints, orphaned edges, cross-graph ids are rejected).

**Offline model — no lost edits:**

- Edits made while the socket is down are persisted to a **localStorage
  queue** (`client/src/offlineQueue.ts`).
- On reconnect the client re-joins its graph, receives an authoritative
  `graph:load` snapshot, then **replays the queued ops**. Each op is removed
  from the queue only when the server acknowledges it (`op_ack`), so an op can
  never be silently dropped. Duplicates replaying are acked and discarded.

## Data persistence

`GraphStore` (`server/src/store/graphStore.ts`) writes everything to a single
JSON file (`DATA_DIR/graphs.json`) using an **atomic write** (write to a temp
file, then rename) so a crash mid-write cannot corrupt the store. On boot the
store is loaded from disk; a default graph and an initial snapshot are created
when the store is empty. No database is required. Streaming scale (many MB of
edges) should move to a real DB; see [Known limitations](#known-limitations).

## API reference

All endpoints are prefixed with `/api`. Auth via `Authorization: Bearer <token>`.
Errors are `{ "error": { "code", "message", "details?" } }`.

| Method | Path | Access | Description |
|--------|------|--------|-------------|
| `POST` | `/auth/register` | public | Create account (always `viewer`) |
| `POST` | `/auth/login` | public | Sign in, returns JWT + user |
| `GET` | `/auth/me` | auth | Current user |
| `GET` | `/users` | admin | List users |
| `PATCH` | `/users/:id/role` | admin | Change a user's role |
| `GET` | `/graphs` | optional | List graphs |
| `GET` | `/graphs/:id` | optional | Full graph (nodes/edges/groups) |
| `POST` | `/graphs` | editor | Create a graph |
| `GET` | `/graphs/:id/nodes` | optional | List nodes |
| `POST` | `/graphs/:id/nodes` | editor | Create a node |
| `GET` | `/graphs/:id/nodes/:nodeId` | optional | Get a node |
| `PATCH` | `/graphs/:id/nodes/:nodeId` | editor | Update a node |
| `DELETE` | `/graphs/:id/nodes/:nodeId` | editor | Delete a node |
| `POST` | `/graphs/:id/edges` | editor | Create an edge |
| `PATCH` | `/graphs/:id/edges/:edgeId` | editor | Update an edge (label, weight, directed) |
| `DELETE` | `/graphs/:id/edges/:edgeId` | editor | Delete an edge |
| `POST` | `/graphs/:id/groups` | editor | Create a group (title, nodeIds) |
| `PATCH` | `/graphs/:id/groups/:groupId` | editor | Update a group (title, nodeIds) |
| `DELETE` | `/graphs/:id/groups/:groupId` | editor | Delete a group |
| `GET` | `/search?q=&graphId=` | optional | Search nodes/edges |
| `GET` | `/graphs/:id/history` | optional | List snapshots |
| `POST` | `/graphs/:id/snapshots` | editor | Create a snapshot |
| `POST` | `/graphs/:id/history/restore` | editor | Restore a snapshot (reversible) |
| `POST` | `/graphs/:id/export` | auth | Export graph as JSON |
| `GET` | `/graphs/:id/export/csv` | auth | Export graph as CSV |
| `POST` | `/graphs/:id/import/csv` | editor | Import CSV (kind,title,description,tags,from,to,label,directed) |
| `GET` | `/ai/status` | public | Whether a REAL AI provider is configured and active |
| `POST` | `/ai/suggest` | optional | Rank related concepts (real LLM when configured) |
| `POST` | `/ai/tags` | optional | Auto-tag a node from its text |
| `GET` | `/ai/duplicates` | optional | Detect duplicate nodes in a graph |
| `GET` | `/ai/relationships` | optional | Suggest new edges between nodes |
| `GET` | `/ai/summarize` | optional | Summarize a graph or node neighbourhood |
| `GET` | `/health`, `/ready` | public | Liveness / readiness |

## AI (real LLM)

IdeaGraph ships with a **real, multi-feature LLM engine** backed by
OpenAI-compatible endpoints, plus a deterministic offline fallback.

**To enable REAL AI**, set `AI_API_KEY` (see `.env.example`). With a key the
app switches from the local engine to genuine LLM calls for:

- **`/ai/suggest`** — semantic related-concept ranking over node metadata.
- **`/ai/tags`** — auto-tag an untagged node from its title/description.
- **`/ai/duplicates`** — detect likely duplicate nodes.
- **`/ai/relationships`** — suggest new edges between disconnected nodes.
- **`/ai/summarize`** — a concise review of the whole graph or a single node.

Provider auto-detection: OpenRouter keys (`sk-or-…`) use
`https://openrouter.ai/api/v1` and
`nvidia/nemotron-3-ultra-550b-a55b:free` by default; setting
`AI_PROVIDER=openrouter` makes the same choice explicit. You can override
with `AI_BASE_URL` / `AI_CHAT_MODEL` for any OpenAI-compatible service
(DeepSeek, Groq, Together, Azure OpenAI, vLLM, Ollama…).

- **Without a key** (`AI_PROVIDER=auto`, no `AI_API_KEY`), a deterministic
  local engine (`server/src/ai/deterministic.ts`) scores candidates by tag
  Jaccard + keyword overlap + shared neighbours. It works fully offline and is
  never marketed as an LLM — **`/ai/status` reports `realAI:true` only when a
  real provider is active**, and the client AI panel labels its source
  honestly.
- Real provider calls degrade gracefully to the local engine if the provider
  is unreachable or returns unparseable output (with retries/backoff on
  transient failures), so a provider outage never breaks the app.

## Tests

```bash
npm -w server test          # 57 tests (unit, auth, security, realtime, CRUD,
                            #           history, import/export, AI)
npm -w client run typecheck # client typecheck
```

The suite covers the previously-unproven claims: forged/expired/wrong-secret
JWTs are rejected, no stack traces leak, cross-graph ops fail, a viewer cannot
mutate, offline-duplicate ops are idempotent, and the register privilege-
escalation fix holds.

## Production notes

- **HTTPS**: run behind a TLS terminator (Caddy/Nginx); set `CORS_ORIGIN` to
  your real origin.
- **Secret rotation**: generate a fresh `JWT_SECRET` per environment.
- **One process** is enough to serve both the API and the built client. Scale
  the server horizontally by pointing replicas at shared storage (move the
  store to a DB first — see limitations).
- **Backups**: `DATA_DIR/graphs.json` is a single file; back it up on a
  schedule.

## Project layout

```
.
├── server/           Express + Socket.io backend (canonical)
│   ├── src/
│   │   ├── index.ts          bootstrap, static client, health
│   │   ├── routes.ts         REST factory
│   │   ├── auth/             JWT + password hashing
│   │   ├── store/            durable JSON GraphStore
│   │   ├── realtime/         socket.io rooms + op apply
│   │   ├── ai/               suggestion providers
│   │   └── __tests__/        bun:test suite
│   └── package.json
├── client/           React + Vite frontend (canonical)
│   └── src/
│       ├── api.ts            typed REST client
│       ├── realtime.ts       socket lifecycle + offline replay
│       ├── state/store.ts    zustand graph store
│       └── ui/               Login, Toolbar, Canvas, Inspector, StatusPill
├── .env.example       documented configuration
├── package.json       npm workspace (server + client)
└── .gitignore
```

## Known limitations

- **JSON file store** is atomic and restart-safe but not built for very large
  graphs or multi-instance scale. For huge graphs, swap `GraphStore` for a
  real DB behind the same interface.
- **Reads are public** by default (`optionalAuth`). Gating reads is a one-line
  change but not the default.
- **Edits use last-write-wins** — no OT or rich field-level merge. Fine for
  small teams; document the rule for concurrent edits.
- **Groups** exist in the data model and are persisted/served, but there is
  no group-editing UI yet; they'll round-trip through export/import and the
  API.
- **Realtime inherent tradeoff**: the client applies local ops optimistically.
  Under simultaneous conflicting edits, the server's accepted version is
  authoritative after the next snapshot.
- The previous Neo4j/Postgres seed scripts (`scripts/fallback-seed.js`) and
  the legacy `backend/`/`frontend/` split were removed as part of the
  cleanup. Only the JSON-backed single-architecture remains.

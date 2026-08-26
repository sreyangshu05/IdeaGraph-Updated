# Architecture

## System context

```mermaid
flowchart LR
  Browser[React + Vite client] -->|REST /api with JWT| API[Express API]
  Browser -->|Socket.IO with JWT| Realtime[Realtime gateway]
  API --> Store[GraphStore]
  Realtime --> Store
  Store --> Disk[(Atomic graphs.json)]
  API --> AI[AI provider abstraction]
  AI --> Router[OpenRouter or compatible endpoint]
  AI --> Local[Deterministic local engine]
```

## Repository layout

- `client/` contains the React application, Zustand state, typed API client, realtime client, offline queue, canvas, toolbar, and Inspector.
- `server/` contains Express routes, Socket.IO, authentication, the durable store, AI providers, and tests.
- `scripts/` contains supporting setup/seed utilities.
- `docs/` contains portfolio and engineering documentation.

## Request paths

### REST

1. The client reads the JWT from its auth session.
2. `api.ts` sends a bearer token and parses structured errors.
3. Express routes validate the graph/resource input.
4. `requireAuth` or `requireRole` resolves the live user role from the store.
5. Mutations update `GraphStore` and persist through an atomic temporary-file rename.

### Realtime

1. Socket.IO authenticates the JWT during the handshake.
2. A client joins exactly one `graph:<id>` room.
3. The server validates graph scope, role, operation shape, and operation id.
4. The operation is applied once and persisted.
5. The sender receives an acknowledgement; peers receive the operation broadcast.

### Offline editing

1. The client applies an operation optimistically.
2. If disconnected, it stores the operation in local storage.
3. Reconnect first loads an authoritative snapshot.
4. Only queued operations for the active graph are replayed.
5. Operations leave the queue only after acknowledgement.

## Consistency model

IdeaGraph uses an intentionally small collaboration model:

- globally unique operation ids provide idempotency;
- server acceptance order provides last-write-wins updates;
- graph rooms prevent cross-graph broadcasts;
- snapshots provide explicit recovery points;
- the server snapshot is authoritative after reconnect or restore.

## Tradeoffs

The JSON store is easy to run and safe for a small deployment, but it is not a replacement for a database at high write volume or horizontal scale. Last-write-wins is practical for a small team but does not provide rich conflict merging.

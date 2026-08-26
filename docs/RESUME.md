# Resume-Ready Project Material

## Project title

**IdeaGraph | Realtime Collaborative Knowledge-Graph Editor**

## One-line description

Built a full-stack collaborative graph editor where teams map ideas, connect relationships, manage revisions, and receive AI-assisted insights with secure role-based access and offline-safe synchronization.

## Resume bullets

- Built a TypeScript monorepo with a React/Vite canvas client and Node.js/Express/Socket.IO backend for realtime collaborative knowledge-graph editing.
- Implemented JWT authentication, scrypt password hashing, live role resolution, and viewer/editor/admin authorization with server-side enforcement.
- Designed graph-scoped Socket.IO rooms with acknowledged, idempotent operations, optimistic UI updates, last-write-wins conflict handling, and cross-graph isolation.
- Prevented silent offline data loss with an acknowledgement-based local operation queue, authoritative reconnect snapshots, and graph-aware replay.
- Delivered node, edge, group, search, tag filtering, keyboard navigation, snapshots, reversible restore, CSV import, and JSON/CSV export workflows.
- Added an OpenRouter-first AI provider using `nvidia/nemotron-3-ultra-550b-a55b:free`, with timeout/retry handling and a deterministic local fallback for resilient suggestions.
- Hardened persistence with atomic JSON writes, restart recovery, cascade deletion, input validation, structured errors, CORS restrictions, and security headers.
- Created focused coverage for authentication, authorization, realtime operations, persistence, import/export, AI request handling, and failure recovery.

## Short portfolio version

IdeaGraph is a realtime collaborative knowledge-graph application. It combines a React canvas with an Express and Socket.IO backend, secure JWT/RBAC authentication, atomic persistence, offline-safe operation replay, version history, import/export, and an OpenRouter-backed AI assistant that gracefully falls back to local deterministic analysis.

## Technical skills demonstrated

- TypeScript and full-stack monorepo design
- React, Zustand, Vite, responsive UI, and accessibility
- Node.js, Express, REST API design, and structured errors
- Socket.IO rooms, event protocols, acknowledgements, and reconnection
- JWT, scrypt, RBAC, CORS, secure headers, and threat-aware validation
- Atomic persistence and recovery-oriented state management
- OpenAI-compatible APIs, OpenRouter, JSON-mode prompting, retries, and fallback design
- Bun tests, TypeScript typechecking, and production builds

## Interview talking points

### Why use optimistic updates?

They make dragging and editing feel immediate. The server remains authoritative, and acknowledgement plus snapshot reload provides convergence after failure or reconnect.

### Why not let users self-select admin?

An unchecked registration role would be a privilege-escalation vulnerability. IdeaGraph records elevated-access requests and requires an existing admin to approve them.

### Why keep a local AI engine?

External providers are optional and can be slow, rate-limited, or unavailable. The deterministic engine preserves useful behavior, fast local development, and offline operation without pretending it is an LLM.

### Why JSON persistence?

It keeps the project runnable with no external database and uses atomic writes for crash safety. The documented scaling boundary is to replace the store behind the same interface when deployment size requires it.

## Honest limitations to mention

- The JSON store is intended for small single-instance deployments.
- Last-write-wins is simpler than rich conflict-free text merging.
- Production deployment still requires TLS, secret management, backups, and a real domain configuration.
- AI quality depends on the configured external model; local fallback is intentionally heuristic.

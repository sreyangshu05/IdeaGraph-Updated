# Deployment Guide

## Local development

```bash
npm install
copy .env.example .env
npm run start:server
npm run start:client
```

Open `http://localhost:3000`. The Vite server proxies REST and Socket.IO traffic to the API on port `4000`.

## Required environment

```env
PORT=4000
DATA_DIR=./data
JWT_SECRET=replace-with-a-long-random-secret
CORS_ORIGIN=http://localhost:3000
```

Optional AI configuration:

```env
OPENROUTER_API_KEY=your-key
AI_PROVIDER=auto
AI_TIMEOUT_MS=8000
```

## Production build

```bash
npm run build
node server/dist/index.js
```

The server serves `client/dist` when it exists, allowing a single process to host the built application and API.

## Operational checks

- `GET /health` confirms process liveness.
- `GET /ready` confirms the data directory is writable.
- Review the active provider through `GET /api/ai/status`.
- Back up `DATA_DIR/graphs.json` regularly.
- Use TLS through a reverse proxy and set a production `CORS_ORIGIN`.

## Scaling guidance

The atomic JSON store is appropriate for a small, single-instance deployment. For high write volume, large graphs, or multiple server instances, keep the `GraphStore` interface and replace its implementation with a transactional database and shared realtime coordination.

## Failure handling

- External AI failure falls back to local deterministic results.
- Temporary client disconnection queues operations locally.
- Reconnect reloads an authoritative graph snapshot before replay.
- API errors use structured responses suitable for UI notifications.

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

## Recommended hosted layout

- **Frontend:** Vercel, using the `client` Vite build.
- **Backend:** Render Web Service, running the Express + Socket.IO server.
- **Database:** Neon Postgres free plan is the recommended database for the
	future database-backed store migration. The current application does not
	use `pg` yet; it persists to `DATA_DIR/graphs.json`.

The JSON store is not durable on Render's free tier because its filesystem is
ephemeral. Use this deployment for demos only, or attach a Render persistent
disk (paid) until the Postgres store adapter is implemented. Do not present a
free Render instance as production data storage.

## Production build

```bash
npm ci
npm run build
npm --workspace server run start
```

The server serves `client/dist` when it exists, allowing a single process to host the built application and API.

## Render backend

The repository includes `render.yaml` for a web service blueprint. Set these
environment variables in Render:

```env
JWT_SECRET=<long random value>
ADMIN_EMAIL=<administrator email>
ADMIN_PASSWORD=<strong administrator password>
CORS_ORIGIN=https://<your-vercel-project>.vercel.app
DATA_DIR=./data
DATABASE_URL=<your Neon connection string>
AI_PROVIDER=local
```

The `PORT` value is supplied by Render. Add `OPENROUTER_API_KEY` only when
real AI features are required. Socket.IO requires a Render Web Service, not a
serverless function. `DATABASE_URL` is included for the planned Postgres
adapter; the current release still reads and writes `DATA_DIR/graphs.json`.

On a fresh deployment, the first registration must match both `ADMIN_EMAIL`
and `ADMIN_PASSWORD` exactly. It becomes the only initial administrator; all
later registrations are viewers. If users already exist in `DATA_DIR`, these
bootstrap settings do not change existing roles.

## Vercel frontend

The repository includes `vercel.json`. Set this Vercel environment variable
for the production deployment:

```env
VITE_SERVER_URL=https://<your-render-service>.onrender.com
```

Vite embeds `VITE_*` values at build time, so redeploy after changing this
value. Keep `CORS_ORIGIN` on Render exactly aligned with the Vercel origin.

## Operational checks

- `GET /health` confirms process liveness.
- `GET /ready` confirms the data directory is writable.
- Review the active provider through `GET /api/ai/status`.
- Back up `DATA_DIR/graphs.json` regularly when using a persistent disk.
- Use TLS through a reverse proxy and set a production `CORS_ORIGIN`.

## Scaling guidance

The atomic JSON store is appropriate for a small, single-instance deployment. For high write volume, large graphs, or multiple server instances, keep the `GraphStore` interface and replace its implementation with a transactional database and shared realtime coordination.

## Failure handling

- External AI failure falls back to local deterministic results.
- Temporary client disconnection queues operations locally.
- Reconnect reloads an authoritative graph snapshot before replay.
- API errors use structured responses suitable for UI notifications.

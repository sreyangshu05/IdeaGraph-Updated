# API Reference

All routes are prefixed with `/api`. Authenticated routes use `Authorization: Bearer <JWT>`. Errors use `{ "error": { "code", "message", "details"? } }`.

## Auth and access

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| POST | `/auth/register` | Public | Create a viewer account; optionally request admin approval |
| POST | `/auth/login` | Public | Authenticate and receive a JWT |
| GET | `/auth/me` | Authenticated | Return the live user profile and role |
| GET | `/users` | Admin | List users |
| PATCH | `/users/:id/role` | Admin | Change a user's role |
| GET | `/access-requests` | Admin | List access requests |
| POST | `/access-requests` | Authenticated | Request editor or admin access |
| PATCH | `/access-requests/:id` | Admin | Approve or reject a request |

## Graph and editing

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/graphs` | Optional | List graphs |
| GET | `/graphs/:id` | Optional | Read a graph |
| POST | `/graphs` | Editor | Create a graph |
| GET | `/graphs/:id/nodes` | Optional | List nodes |
| POST | `/graphs/:id/nodes` | Editor | Create a node |
| PATCH | `/graphs/:id/nodes/:nodeId` | Editor | Update a node |
| DELETE | `/graphs/:id/nodes/:nodeId` | Editor | Delete a node |
| POST | `/graphs/:id/edges` | Editor | Create an edge |
| DELETE | `/graphs/:id/edges/:edgeId` | Editor | Delete an edge |
| POST/PATCH/DELETE | `/graphs/:id/groups...` | Editor | Manage groups |

## History and data

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/graphs/:id/history` | Optional | List snapshots |
| POST | `/graphs/:id/snapshots` | Editor | Create a snapshot |
| POST | `/graphs/:id/history/restore` | Editor | Restore a snapshot |
| POST | `/graphs/:id/export` | Authenticated | Export JSON |
| GET | `/graphs/:id/export/csv` | Authenticated | Export CSV |
| POST | `/graphs/:id/import/csv` | Editor | Import CSV |
| GET | `/search?q=&graphId=` | Optional | Search graph metadata |

## AI and health

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/ai/status` | Public | Report active provider mode |
| GET | `/ai/suggest` | Optional | Suggest related nodes |
| POST | `/ai/tags` | Optional | Suggest tags |
| GET | `/ai/duplicates` | Optional | Detect duplicate nodes |
| GET | `/ai/relationships` | Optional | Suggest relationships |
| GET | `/ai/summarize` | Optional | Summarize a graph or node neighborhood |
| GET | `/health` | Public | Liveness check |
| GET | `/ready` | Public | Persistence readiness check |

## Realtime events

- Client to server: `join_graph`, `operation`, `sync_request`.
- Server to client: `graph:load`, `op_ack`, `broadcast_op`, `join_error`.

# Security Model

## Authentication

- Passwords are hashed with Node's built-in scrypt and random salts.
- Password hashes and salts are never included in public user responses.
- JWTs are signed with HS256 and have configurable expiry.
- Invalid, expired, or wrong-secret tokens are rejected.
- Login uses a generic invalid-credentials response to reduce account enumeration.

## Authorization

- `viewer` can read but cannot mutate.
- `editor` can mutate graph content.
- `admin` can manage users and approve access requests.
- Server middleware resolves the live role from persisted user data on every protected request.
- Socket.IO handshakes also verify that the account still exists.
- Registration cannot self-assign a privileged role; elevated access is approval-based.

## Data and transport controls

- CORS uses an explicit origin allowlist.
- Responses include anti-sniffing, frame, and referrer-policy headers.
- Graph operations are scoped to one graph room.
- Reserved server operation ids and malformed operations are rejected.
- Node deletion cascades incident edges and group membership.
- CSV and graph identifiers are validated before use.
- Internal errors are returned without stack traces.

## Secrets

- Runtime `.env` files and persisted data are excluded from source control.
- `JWT_SECRET`, `OPENROUTER_API_KEY`, and provider credentials must be injected through environment configuration.
- Any credential ever pushed to a remote repository must be rotated at the provider, even after local history cleanup.

## Security boundaries to explain in interviews

The browser is treated as untrusted. Optimistic UI is only a presentation optimization; the server validates authorization, graph scope, operation shape, endpoints, and persistence before accepting a mutation.

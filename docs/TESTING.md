# Testing and Verification

## Commands

Run from the repository root:

```bash
npm install
npm -w server test
npm -w server run typecheck
npm -w client run typecheck
npm run build
```

The server test command uses Bun's `bun:test` runner. Install Bun separately if `bun` is not available on the machine.

## Test areas

### Server and domain

- graph store persistence and restart recovery;
- node, edge, and group CRUD;
- node deletion cascades;
- input limits and validation;
- snapshot creation and reversible restore;
- CSV import/export;
- authentication and live role resolution;
- viewer/editor/admin authorization;
- access request approval;
- prototype-pollution and malformed-input defenses.

### Realtime

- authenticated Socket.IO connections;
- graph room isolation;
- operation acknowledgements;
- duplicate operation suppression;
- invalid and cross-graph operation rejection;
- broadcasts and authoritative snapshot loading;
- restore synchronization;
- offline queue replay behavior.

### AI

- deterministic ranking and limits;
- OpenAI-compatible request construction;
- OpenRouter endpoint/model selection;
- bearer auth and JSON mode;
- transient retry behavior;
- defensive JSON parsing;
- invalid model output fallback;
- auto-tag, duplicate, relationship, and summary feature mappings.

### Client

- TypeScript compilation;
- production Vite build;
- typed API compatibility;
- responsive and accessible component structure.

## Verification philosophy

The project tests security and failure paths as first-class behavior. In particular, the local fallback, server authority after reconnect, and acknowledgement-based queue are part of the product contract, not incidental error handling.

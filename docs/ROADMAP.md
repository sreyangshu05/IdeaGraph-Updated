# Roadmap and Known Limitations

## Near term

- Add browser-level end-to-end tests for registration, editing, reconnect, export, and access approval.
- Add a visible admin user-management table alongside the access-request panel.
- Add CSV export controls and confirmation states for large downloads.
- Add provider latency, fallback count, and request failure metrics.
- Add a formal migration/versioning layer for persisted JSON data.

## Scaling

- Replace the JSON store with a transactional database behind the existing store boundary.
- Move operation coordination to shared infrastructure for multiple server instances.
- Add pagination and viewport-aware loading for very large graphs.

## Collaboration

- Add richer conflict resolution for concurrent field edits.
- Add presence indicators and active-user cursors.
- Add operation history and per-user audit trails.

## Security and operations

- Add refresh-token rotation or an external identity provider for larger deployments.
- Add rate limiting and account lockout policy.
- Store secrets in a managed secret vault.
- Add automated dependency and vulnerability scanning in CI.
- Enforce private-read mode for deployments containing sensitive graphs.

## Product

- Add richer group visualization and collapse/expand behavior.
- Add graph templates and configurable node types.
- Add AI model/provider selection in the admin configuration surface.
- Add export formats such as GraphML and Mermaid.

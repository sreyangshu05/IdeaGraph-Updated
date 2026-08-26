# Feature Inventory

## Authentication and access

- Account registration and login.
- scrypt password hashing with per-password salts.
- Signed JWT sessions with expiry.
- Live role resolution so role changes apply without trusting stale token claims.
- Viewer, editor, and admin roles.
- Registration-time requests for elevated access.
- Admin approval or rejection of pending access requests.

## Graph editing

- Create, update, and delete nodes.
- Edit titles, descriptions, tags, and coordinates.
- Create directed links by dragging between nodes.
- Edit link labels and delete links.
- Create, rename, delete, and manage group membership.
- Multi-select nodes and links.
- Optimistic local editing with server reconciliation.

## Canvas interaction

- Pan and zoom to cursor position.
- Fit graph content to the viewport.
- Search node titles and tags.
- Filter by tags.
- Keyboard shortcuts: `N` add node, `E` link mode, `F` fit, `Delete` remove selection, `Escape` clear selection.
- Responsive Inspector panel with a mobile bottom-sheet layout.

## Collaboration and recovery

- Authenticated Socket.IO graph rooms.
- Operation acknowledgements and duplicate suppression.
- Offline local queue with graph-aware replay.
- Realtime snapshot synchronization after restore and import.
- Version snapshots with automatic backup before restore.

## Data workflows

- JSON graph export.
- CSV graph export.
- CSV import with validation, endpoint resolution, deterministic layout, and an import report.
- Public search/read routes with configurable hardening for private deployments.

## AI assistance

- Related-node suggestions.
- Automatic tag suggestions.
- Duplicate detection.
- Relationship suggestions.
- Graph and node summaries.
- OpenRouter-first external provider configuration.
- Local deterministic fallback when no key exists or an external call fails.

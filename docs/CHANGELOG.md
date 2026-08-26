# Changelog

## 2026-08-26

### Added

- OpenRouter-first AI provider configuration.
- Nemotron default model: `nvidia/nemotron-3-ultra-550b-a55b:free`.
- `OPENROUTER_API_KEY` environment-variable support.
- Local deterministic AI fallback for provider failures and offline use.
- AI request timeout and transient retry handling.
- Access-request workflow for editor/admin approval.
- Resume-ready and portfolio documentation set.

### Improved

- JSON export falls back to the loaded local graph snapshot when the API is temporarily unavailable.
- AI status messaging identifies the active provider mode.
- Startup auth refreshes the live user role instead of relying only on cached session data.

## Earlier work

- Replaced fabricated authentication with signed JWT sessions.
- Added scrypt password hashing and server-side role enforcement.
- Added atomic graph persistence and restart recovery.
- Added Socket.IO collaboration with acknowledged operations.
- Added offline queue replay, graph rooms, snapshots, groups, import/export, and graph search.
- Added React canvas editing with keyboard and pointer interactions.

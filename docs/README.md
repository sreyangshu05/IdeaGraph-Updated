# IdeaGraph Documentation

IdeaGraph is a realtime collaborative knowledge-graph editor built as a TypeScript monorepo.

## Documentation map

- [Project overview](PROJECT_OVERVIEW.md) - concise product and engineering summary
- [Architecture](ARCHITECTURE.md) - client, server, persistence, and realtime design
- [Features](FEATURES.md) - user-facing capability inventory
- [API reference](API_REFERENCE.md) - REST endpoints and access rules
- [Security](SECURITY.md) - authentication, authorization, data handling, and risks
- [AI system](AI.md) - OpenRouter-first provider flow and local fallback
- [Testing](TESTING.md) - test strategy and verification commands
- [Deployment](DEPLOYMENT.md) - local, production, and operations guidance
- [Resume material](RESUME.md) - project description, bullets, and interview talking points
- [Roadmap](ROADMAP.md) - practical next steps and known limitations

## Quick facts

| Area | Implementation |
| --- | --- |
| Frontend | React 18, TypeScript, Vite, Zustand |
| Backend | Node.js, Express, Socket.IO, TypeScript |
| Auth | Signed HS256 JWTs and scrypt password hashing |
| Persistence | Atomic JSON file store with restart-safe writes |
| Collaboration | Graph-scoped realtime rooms and acknowledged operations |
| AI | OpenRouter-compatible LLM provider plus deterministic local fallback |
| Validation | TypeScript builds, Bun server tests, client typecheck |

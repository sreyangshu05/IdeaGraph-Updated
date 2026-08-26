# Project Overview

## Product

IdeaGraph is a collaborative canvas for turning ideas into a navigable knowledge graph. Users create nodes, connect relationships, organize groups, search metadata, inspect history, and collaborate across browser sessions.

## Problem

Traditional notes are linear and disconnected. IdeaGraph gives teams a spatial model where concepts, relationships, metadata, and revisions remain visible together.

## Engineering goals

- Make graph editing responsive through optimistic local updates.
- Keep server state authoritative and durable.
- Prevent unauthorized mutations with server-side role checks.
- Preserve edits made during temporary network loss.
- Offer useful suggestions even when external AI is unavailable.
- Keep the system small enough to run locally without a database.

## Current scope

The application includes a React canvas, typed REST API, Socket.IO collaboration, JWT authentication, viewer/editor/admin roles, access requests, graph CRUD, node and edge editing, groups, snapshots, CSV import, JSON/CSV export, search, and AI-powered graph assistance.

## Technology summary

- TypeScript across the client and server.
- React and Zustand for the interactive editor.
- Express for HTTP APIs.
- Socket.IO for authenticated graph rooms.
- Node crypto scrypt for password hashing.
- Atomic JSON persistence for the MVP deployment model.
- OpenRouter-compatible chat completions for external AI.

## Portfolio positioning

This is a full-stack collaboration product rather than a static CRUD demo. The strongest engineering themes are authorization correctness, realtime consistency, offline recovery, persistence safety, and graceful AI degradation.

# Architecture

A map of how Physalis works, how processes and packages fit together and where to find the code.

## Overview

Physalis is a personal workspace with tasks, collaborative docs, attachments, hybrid search, an AI chat and an MCP server for external agents.

Principles:

- **PostgreSQL is the source of truth.** Structured data lives there and attachments in S3-compatible storage (SeaweedFS). Embeddings, chunks and extracted links are projections that can be rebuilt.
- **One write path.** Every domain mutation goes through `packages/core`. API routes, MCP tools, workers and the frontend do not write SQL.
- **Explicit consistency.** Items carry a `revision`; an update with a stale revision fails with a conflict instead of overwriting.
- **AI stays off the synchronous path.** Saving commits at once; indexing, embeddings, text extraction and link extraction run in background jobs.
- **Metadata-only telemetry.** Traces, metrics and logs carry ids, enums and counts, never titles, descriptions, search text, emails or secrets.

## Processes and packages

The repository is a pnpm and Turborepo TypeScript monorepo.

### Processes (`apps/`)

- **`apps/web`**: Vite and React single-page app. Routing, data fetching and HTTP access (`src/api/`). It has no styling of its own and renders screens from `@physalis/ui`.
- **`apps/api`**: Hono HTTP server with `@hono/zod-openapi`. REST and server-sent events, the MCP server at `/mcp` and the OAuth endpoints for MCP clients. Domain modules are in `src/modules/`, shared infrastructure in `src/platform/`.
- **`apps/mcp`**: stateless Streamable HTTP MCP server, mounted inside the API process.
- **`apps/collab`**: Hocuspocus and Yjs WebSocket server, the only writer of the binary state of docs.
- **`apps/worker`**: pg-boss job runner.
- **`apps/ops`**: backup scheduler and operational commands (restore, recovery, key rotation).
- **`apps/plate-proof`**: standalone proof of the editor stack.

### Packages (`packages/`)

- **`core`**: domain rules and persistence; the only write path.
- **`contracts`**: Zod schemas shared by every process.
- **`db`**: Drizzle schema and SQL migrations for PostgreSQL 18.
- **`ai`**: provider registry, model catalog, fake providers and budget-guarded calls.
- **`backup`**: encrypted backup format and destinations.
- **`telemetry`**: OpenTelemetry setup, span names and allowed attributes.
- **`ui`**: design system, screens and Storybook.
- **`i18n`**: interface texts in English and Brazilian Portuguese; only `ui` and `apps/web` import it.
- **`dashboards`**: Grafana dashboards and alerts as code.
- **`evals`**: search quality evaluation against a fixed synthetic corpus.
- **`testing`**: PostgreSQL containers, database templates, factories and seed data.

## System diagram

```mermaid
flowchart LR
  Web["apps/web<br/>Vite + React"] -->|REST, SSE| API
  Agents["Agents<br/>MCP clients"] -->|"/mcp with OAuth or token"| API
  Web -->|WebSocket /collab| Collab["apps/collab<br/>Hocuspocus + Yjs"]
  UI["packages/ui"] -.->|screens| Web
  API["apps/api<br/>Hono, mounts apps/mcp"] --> Core["packages/core<br/>single write path"]
  Collab --> Core
  Worker["apps/worker<br/>pg-boss"] --> Core
  API -.-> AI["packages/ai"]
  Worker -.-> AI
  Core --> PG[("PostgreSQL 18<br/>pgvector, full text, job queue")]
  Core --> S3[("SeaweedFS<br/>attachments")]
  API & Worker & Collab -.->|OpenTelemetry| LGTM["Grafana LGTM"]
```

## Writes through `packages/core`

Idempotent mutations go through `executeIdempotentWrite` (`packages/core/src/shared/persistence/write-pipeline.ts`):

1. Before the transaction, the request is validated, hashed and given a trace.
2. In one PostgreSQL transaction, the actor is checked according to the access mode. For an agent, existing targets are checked against the places of its connection before the idempotency key is claimed.
3. The idempotency key is claimed. A repeated request with the same content returns the stored response; different content with the same key is a conflict.
4. The operation takes its domain locks, checks the agent's write permission and destination, performs the change, enqueues follow-up jobs and records activity.
5. The change, the activity, the jobs and the stored response commit or roll back together.

The lock order is idempotency key, then agent work period, then domain locks.

## Collaborative docs

The editor is Plate (Slate) over Yjs, served by Hocuspocus.

- The canonical state is the Yjs binary; JSON blocks and Markdown are derived from it.
- `apps/collab` is the only process that writes it. It also records the version history in the same transaction.
- Docs carry the version of the editor schema, and older docs are upgraded on load and in the background.
- Edits by agents and version restores do not touch Yjs from the API: `packages/core` enqueues a job on the `doc-ops` queue, which `apps/collab` applies in order.

## Background jobs

pg-boss runs inside the same PostgreSQL database, so a job is enqueued in the same transaction as the write. The queues are declared in `packages/core/src/queue/registry.ts`:

| Queue | Purpose |
| :--- | :--- |
| `reminders-dispatch` | Fires due reminders |
| `notifications-cleanup` | Removes notifications older than 90 days |
| `file-cleanup` | Removes expired and orphaned files |
| `doc-ops` | Applies server-side doc operations (consumed by `apps/collab`) |
| `chunk-embed` | Indexes an item into chunks and embeddings |
| `reindex` | Reindexes a workspace when the embedding or chunking setup changes |
| `link` | Periodic sweep that extracts `TASK-n`, `DOC-n` and `[[wikilinks]]` references |
| `link-item` | Extracts the links of one item right after a write |
| `extract` | Extracts text from attachments (PDF, DOCX, text and Markdown; no OCR) |
| `import-retry` | Retries failed Obsidian import notes |
| `trash-purge` | Daily purge of what has been in the Trash for 30 days |
| `github-sync` | Updates the status of linked GitHub pull requests |

Each queue has a dead-letter queue, created by the migration step. Handlers are idempotent and validate their payloads.

## Search and indexing

The code is in `packages/core/src/modules/brain/`.

- Search fuses full-text search over tasks and docs with semantic search (exact cosine distance with `pgvector`) by reciprocal rank fusion. The full-text index keeps the English and the Portuguese stems of every text, ignoring accents, so a search finds both languages whatever the language of the profile.
- Without embeddings, or if the semantic layer is slow or failing, search returns the text results and says it is degraded.
- Workspace, archived and deleted items and the places of an agent connection are filtered in SQL before the result limit.
- Indexing works by generation: a job computes chunks and vectors outside the transaction and publishes them only if the item has not changed.
- `graph-reader.ts` is the only reader of link neighborhoods; it applies authorization and size limits.

## AI

`packages/ai` wraps the Vercel AI SDK behind a registry of providers (Anthropic, OpenAI, Google, Ollama and deterministic fake ones for offline use and tests). SDK packages load on first use.

- Keys saved per workspace are encrypted with `SECRETS_KEY`.
- Each call reserves budget before it runs, so parallel calls cannot exceed the daily cap.
- The chat runs on the server and streams the answer; citations are checked by the server, and what it writes shows up as cards that can be undone. Each group of write abilities can be turned off.
- AI actions in the app show a preview before saving.
- Spaces marked "Local only" are kept from cloud providers and from external agents.

## MCP and agent connections

- A connection is authenticated by a revocable token or by OAuth 2.1 with PKCE. It has write permissions, 1 to 20 places (the workspace, spaces, folders or lists) and an expiration of 30, 90 or 365 days, or none. OAuth access tokens last one hour.
- A connection's writes are grouped in work periods, which close after 30 minutes without writes. A period is the unit of history and of undo.
- Moving, archiving and bulk changes to tasks go through plans (`propose_plan`, `get_plan`) that the person approves under "Approvals".
- Uploads and downloads use single-use tickets (`/mcp/uploads/:ticket`, `/mcp/downloads/:ticket`), up to 25 MiB.
- Host and Origin checks, a rate limit per token and a response size limit apply to every call.

## Real-time updates

Database triggers send `pg_notify` messages with only ids and an event type. One listener per API process forwards them over server-sent events (`GET /api/events`), and the browser refetches what changed. WebSockets are used only for docs.

## Security

- Dev and production publish ports on `127.0.0.1` only; production goes through Caddy, which sets the security headers, including a Content Security Policy.
- The API sets security headers, checks the Origin (no CORS) and limits request bodies to 1 MiB, except file uploads (25 MiB). `/mcp` and the OAuth endpoints have their own checks.
- The session is an HttpOnly cookie (`physalis_session`); agent tokens are not accepted on the REST routes.
- Workspace data carries the workspace id in its composite foreign keys, so the database refuses a relation that crosses workspaces.
- AI keys and the GitHub token are encrypted with `SECRETS_KEY`; backups are encrypted with an external master key.
- Against prompt injection: limited permissions and places, idempotent writes, approval for bulk task changes, no shell or SQL tool, and undo.

## Where to find things

| Area | Location |
| :--- | :--- |
| API composition and middleware | `apps/api/src/app.ts` |
| API modules | `apps/api/src/modules/` |
| API shared platform | `apps/api/src/platform/` |
| MCP server and tools | `apps/mcp/src/` |
| Worker entry and embeddings | `apps/worker/src/main.ts`, `apps/worker/src/embedding.ts` |
| Collaboration server | `apps/collab/src/` |
| Core composition | `packages/core/src/create-core.ts` |
| Core modules | `packages/core/src/modules/` |
| Write pipeline | `packages/core/src/shared/persistence/write-pipeline.ts` |
| Queues | `packages/core/src/queue/registry.ts` |
| Contracts | `packages/contracts/src/` |
| Schema and migrations | `packages/db/` |
| AI runtime and budget guard | `packages/ai/src/` |
| Web HTTP client and data hooks | `apps/web/src/api/`, `apps/web/src/data/` |
| Screens and Storybook | `packages/ui/src/` |
| Dependency boundaries | `.dependency-cruiser.cjs` |
| Coverage scopes | `coverage-scopes.json` |
| CI workflows | `.github/workflows/` |

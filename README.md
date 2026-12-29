<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
  <img src="docs/assets/logo-light.svg" alt="Physalis logo" width="112" height="112">
</picture>

# Physalis

**A personal workspace for tasks, docs and AI chat, built around a "Brain" that AI agents query and edit through MCP, always through the same write path.**

[Installation](docs/en/installation.md) · [Documentation](#documentation) · [Architecture](docs/en/architecture.md) · [Contributing](CONTRIBUTING.md)

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-b38f54?style=flat-square)](LICENSE)
[![Backend coverage: 100%](https://img.shields.io/badge/backend%20coverage-100%25-2ea44f?style=flat-square)](docs/en/development.md#tests-and-coverage)
[![Last commit](https://img.shields.io/github/last-commit/jamessonlps/physalis?style=flat-square&color=e38400)](https://github.com/jamessonlps/physalis/commits/main)
[![Open issues](https://img.shields.io/github/issues/jamessonlps/physalis?style=flat-square&color=e38400)](https://github.com/jamessonlps/physalis/issues)
[![Pull requests welcome](https://img.shields.io/badge/PRs-welcome-2ea44f?style=flat-square)](CONTRIBUTING.md)
[![Contributor Covenant](https://img.shields.io/badge/Contributor%20Covenant-adopted-5e0d73?style=flat-square)](CODE_OF_CONDUCT.md)

![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Node 24](https://img.shields.io/badge/Node-24-5fa04e?style=flat-square&logo=nodedotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-149eca?style=flat-square&logo=react&logoColor=white)
![PostgreSQL 18](https://img.shields.io/badge/PostgreSQL-18-4169e1?style=flat-square&logo=postgresql&logoColor=white)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ed?style=flat-square&logo=docker&logoColor=white)](docs/en/installation.md)
[![MCP over Streamable HTTP](https://img.shields.io/badge/MCP-Streamable%20HTTP-111827?style=flat-square&logo=modelcontextprotocol&logoColor=white)](#features)
[![OpenTelemetry](https://img.shields.io/badge/OpenTelemetry-traces%20%7C%20logs%20%7C%20metrics-425cc7?style=flat-square&logo=opentelemetry&logoColor=white)](docs/en/observability.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/tasks-dark.webp">
  <img src="docs/assets/tasks-light.webp" alt="A task board with one task open in the side panel: status, priority, dates, tags, pull requests and custom fields" width="100%">
</picture>

Physalis puts ClickUp-style tasks and Notion-style docs in a single PostgreSQL database. A built-in chat and external agents (Claude Code, Codex, Gemini CLI and other MCP clients) read and write that data through the same core. Each agent has its own connection, with the write permissions and places you choose, and what it writes can be reviewed and undone. It runs on your own machine with Docker Compose.

The interface is in English (the default) and Brazilian Portuguese.

## Table of contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Running it daily](#running-it-daily)
- [Quick start (development)](#quick-start-development)
- [Documentation](#documentation)
- [Project layout](#project-layout)
- [Status](#status)
- [Contributing](#contributing)
- [License](#license)

## Screenshots

**Docs.** Block docs with references to tasks, tables and version history.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/docs-dark.webp">
  <img src="docs/assets/docs-light.webp" alt="A doc about hybrid search, with links to tasks and a table" width="100%">
</picture>

**Brain.** The chat answers from your tasks and docs, shows what it looked up and suggests the next step.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brain-dark.webp">
  <img src="docs/assets/brain-light.webp" alt="The Brain panel next to a task board, listing the tasks that have no assignee" width="100%">
</picture>

The screenshots use sample data.

## Features

**Tasks and lists**

- Spaces, folders (up to 4 levels) and lists, with a short ref on every task (`TASK-123`) and one level of subtasks.
- Statuses per list, in three groups (not started, active, closed), plus priority, start and due dates, estimate and task type.
- List and board views with server-side pagination, inline editing, drag and drop, saved views, grouping, sorting and nested filter groups.
- Bulk actions (up to 100 tasks), move and reparent with undo, archive and restore, and a Trash that keeps deleted tasks and docs for 30 days.
- "My work": the current week, Sunday to Saturday, split into overdue, this week and done.
- Command palette, favorites, quick capture and recent items.
- Installable as an app from the browser.

**Task content**

- Markdown description, tags, custom fields (text, number, date and dropdown), checklists and comments.
- Recurring tasks, reminders with in-app notifications, and dependencies between tasks.
- Links between tasks and docs, and GitHub pull requests linked to a task with their status.

**Docs, files and search**

- Collaborative block docs (Plate editor over Yjs, served by Hocuspocus) with mentions and version history.
- Attachments on tasks and docs, stored in S3-compatible storage (SeaweedFS).
- Hybrid search over tasks and docs: full-text search (in English and Portuguese, ignoring accents) fused with semantic search (pgvector). The semantic layer runs only when an embedding model is configured.

**AI**

- Chat in a side panel, with citations checked by the server, items and files added as context, and conversation export to Markdown.
- The chat can edit tasks and docs and organize folders and lists, with an undo for each change, and propose new tasks that you accept or discard. You can turn each group of abilities off.
- AI actions (write a description, suggest subtasks, build a filter from a sentence) show a preview before anything is saved.
- Providers: Anthropic, OpenAI, Google and Ollama, with encrypted keys per workspace, daily spending caps, and spaces marked "Local only" that are kept from cloud models and external agents.

**Agents through MCP**

- An MCP server at `/mcp`, connected with a token or with OAuth 2.1.
- Each connection has write permissions (none means read-only), places (the whole workspace, or spaces, folders and lists) and an optional expiration.
- Writes are idempotent, conflicting revisions are refused instead of overwritten, and writes are grouped in work periods that you can review and undo.
- Moving, archiving and bulk changes to tasks go through plans that you approve in the interface.
- Obsidian import driven by the agent, with a stable source per note so nothing is duplicated.

**Operations**

- Encrypted backups (AES-256-GCM) of the database and the attachments, to a local folder or an S3 bucket, with scheduled restore drills and master key rotation.
- Grafana dashboards and alerts as code, with traces, logs and metrics that carry metadata only.
- Live updates and optional Google sign-in.

## Running it daily

```sh
cp .env.prod.example .env.prod
pnpm run prod:keys       # master key and generated secrets
pnpm run prod:up         # build and start everything
pnpm run prod:status     # services, last backup and last restore drill
```

The app is served on `http://127.0.0.1:8080`. See [Installation](docs/en/installation.md) for the first account, backups and updates.

## Quick start (development)

You need Node 24 (see `.nvmrc`), pnpm at the version in the `packageManager` field of `package.json`, and Docker with Compose running.

```sh
pnpm install
cp .env.example .env        # adjust the values; .env is not tracked by git
pnpm run infra:up           # PostgreSQL 18, Grafana LGTM and SeaweedFS, on 127.0.0.1
pnpm run db:migrate         # migrations and the job queue schema
pnpm run db:seed            # synthetic data and a dev user
```

Then start the processes, each in its own terminal:

```sh
pnpm run api:dev                        # API and MCP on 127.0.0.1:3001
pnpm run worker:dev                     # background jobs
pnpm run collab:dev                     # collaborative docs
pnpm --filter @physalis/web run dev     # interface on http://localhost:5173
```

Sign in as `dev@physalis.local` with the `SEED_USER_PASSWORD` value from your `.env`.

## Documentation

- [Installation](docs/en/installation.md): daily use with Docker Compose, backups and connecting agents.
- [Configuration](docs/en/configuration.md): every variable of the daily use environment.
- [Observability](docs/en/observability.md): dashboards, alerts and what to do for each one.
- [Development](docs/en/development.md): running from source, tests and migrations.
- [Architecture](docs/en/architecture.md): processes, packages and data flow.
- [Contributing](CONTRIBUTING.md), [security](SECURITY.md) and [code of conduct](CODE_OF_CONDUCT.md).

The design guides are in `packages/ui/src/docs/`.

## Project layout

```text
apps/
  web/            Vite + React interface (data wiring; visuals live in packages/ui)
  api/            Hono HTTP API and OpenAPI contract; mounts the MCP server
  mcp/            MCP server: tools, resources and permission rules
  worker/         pg-boss job runner
  collab/         Hocuspocus server, the only writer of doc state
  ops/            backup, restore and production environment commands
  plate-proof/    proof of the editor stack
packages/
  core/           domain and persistence, the only write path
  contracts/      Zod schemas shared by every process
  db/             Drizzle schema and SQL migrations
  ui/             design system, screens and Storybook
  i18n/           interface texts in English and Brazilian Portuguese
  ai/             provider registry, model catalog and budget-guarded calls
  backup/         encrypted backup format and destinations
  telemetry/      OpenTelemetry setup, span names and allowed attributes
  dashboards/     Grafana dashboards and alerts as code
  evals/          search quality evaluation
  testing/        Testcontainers, factories and the seed
infra/            dev and production Compose files and Grafana provisioning
docs/             documentation
```

## Status

A personal project built for daily use, maintained by one person. There are no tagged releases. Gantt charts, time tracking and automations are not included.

ClickUp, Notion, Obsidian, GitHub and the other product names mentioned here are trademarks of their owners. Physalis is not affiliated with them.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and open an issue before a large change. Report vulnerabilities in private, as described in [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md).

# Physalis

Instructions for coding agents working in this repository.

Read first:

- [CONTRIBUTING.md](CONTRIBUTING.md): language, code rules, boundaries, tests and generated files. They all apply to you.
- [docs/en/architecture.md](docs/en/architecture.md): processes, packages and how a write, a doc edit, a search and an AI call work.
- [docs/en/development.md](docs/en/development.md): setup, commands and tests.
- [docs/en/configuration.md](docs/en/configuration.md) and [docs/en/observability.md](docs/en/observability.md): environment variables, metrics, dashboards and alerts.

## Working rules

- Everything is in English, except the pt-BR catalog in `packages/i18n/src/pt-BR` and the server texts that reach the screen in the language of the person, always next to their English pair.
- No comments in the code. Keep only what a tool reads (shebangs, directives) and, in `packages/ui`, the prop descriptions that Storybook shows. Explain decisions in `docs/en/`.
- TypeScript is strict: no `as` casts (only `as const`), no `@ts-ignore`, no `eslint-disable`, no coverage-ignore comments and no `paths` in a tsconfig.
- Dependencies have exact versions. Do not add exceptions to the minimum publish age and do not allow build scripts.
- Test titles carry ids such as `[area:slug]`. Do not rename an existing id.
- An applied SQL migration never changes. Edit `packages/db/src/schema` and run `pnpm run db:generate`; use `--custom --name=<name>` for hand-written SQL. drizzle-kit does not generate triggers, extensions, search configurations or the byte collation (`COLLATE "C"`) of the `position` columns.

## Backend

- `packages/core` is the only write path. A write takes an idempotency key and runs in one transaction with its activity and its jobs, through `executeIdempotentWrite`. A new port method goes in the factory of its module (`modules/<m>/persistence/factory.ts`), never in `create-core.ts`.
- Rules without I/O go in `modules/<m>/domain`; SQL, transactions, queues and spans go in `persistence`, `queue` and `composition`.
- Every workspace relation carries `workspace_id` in its composite foreign key.
- What an agent connection may see (its places, and never a "Local only" space) is filtered in SQL, before `ORDER BY` and `LIMIT`. An item outside its reach answers `not_found`, the same as one that does not exist.
- An API module (`apps/api/src/modules/<m>`) does not import another module, and the platform imports none. After a route or schema change, regenerate `apps/api/openapi.json`.
- MCP tools have their schemas in `packages/contracts/src/mcp.ts`. New tools go at the end of `MCP_TOOL_NAMES`, and every input that names a task or a doc accepts both the id and the ref.
- Job handlers run at least once, so they are idempotent. The queue schema is created only by the migration step.
- `apps/collab` is the only writer of the Yjs state of a doc. A change in the editor nodes raises `DOC_EDITOR_SCHEMA_VERSION`, with a migration in `apps/collab/src/schema-migrations.ts`.
- Models are called only through `guardedCall` in `packages/ai`. A model never leaves the catalog: it changes its lifecycle.
- Spans come from `withSpan`, metrics from `meter()`, logs from `createLogger()`, with names from the catalogs in `packages/telemetry`. Titles, descriptions, searches, emails, secrets and exception messages never become attributes or log text.

## Interface

- `packages/ui` owns everything visual. `apps/web` has no `className`, `style` or CSS: its routes and containers read the hooks of `src/data` and pass data and callbacks to the screens.
- To build a screen, look for what exists in this order: Screens, Patterns, Domain. The guides are in `packages/ui/src/docs` and in the Guide section of Storybook; start with `building-a-screen.mdx`.
- The hooks of `src/data` have two modes, the API (default) and the simulation (`VITE_DATA=mock`), which never mix. HTTP access lives only in `apps/web/src/api`.
- Interface texts come from `packages/i18n`, in both languages; see its [README](packages/i18n/README.md). Dates, numbers and lists outside a message use `packages/ui/src/lib/format.ts`.
- Run `pnpm run visual:base` before changing `packages/ui`, and `pnpm run visual:diff` at the end; review every difference.

## Verification

- `pnpm run check`: types, lint, unit tests with coverage, boundaries and generated files.
- `pnpm run test:int:coverage`: integration tests, with Docker running. They start their own PostgreSQL.
- `pnpm --filter @physalis/web run e2e`: end-to-end tests in a disposable environment. Use `--grep` to run a part.
- `pnpm run evals:run`: search quality against the versioned corpus.
- `pnpm run prod:verify`: the production environment, in disposable projects.

Never read or create `.env.prod`, use the backup master key or run a command against the `physalis-prod` project: it holds the real data of the person. `prod:verify` is the only way to test that environment.

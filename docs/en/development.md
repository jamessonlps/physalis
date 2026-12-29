# Development guide

Running Physalis from source: setup, tests, migrations, the OpenAPI contract and Storybook. For daily use, see [installation.md](installation.md).

## Prerequisites

- Node.js `>=24.11.1 <25.0.0` (`.nvmrc` pins `24`)
- pnpm `12.15.0` (`packageManager` in the root `package.json`)
- Docker with Compose, for the dev services, the integration tests and the end-to-end tests

## Setup

```sh
pnpm install
cp .env.example .env        # adjust the values; .env is ignored by git
pnpm run infra:up           # PostgreSQL 18 (pgvector), Grafana LGTM, SeaweedFS and the S3 bucket
pnpm run db:migrate         # SQL migrations and the job queue schema
pnpm run db:seed            # synthetic data: two fake workspaces and dev@physalis.local
```

The dev services use the Compose project `physalis` and listen on `127.0.0.1`:

| Service | Default port | Variable |
| :--- | :--- | :--- |
| PostgreSQL | `5432` | `POSTGRES_PORT` |
| Grafana | `3000` | `GRAFANA_PORT` |
| OTLP gRPC / HTTP | `4317` / `4318` | `OTLP_GRPC_PORT` / `OTLP_HTTP_PORT` |
| SeaweedFS S3 | `8333` | `S3_PORT` |

`pnpm run infra:down` stops the containers and keeps the volumes. `pnpm run infra:logs` follows the logs.

## Running the processes

Run `db:migrate` first (the worker never creates the queue schema), then start each process in its own terminal:

```sh
pnpm run api:dev                        # API and MCP on 127.0.0.1:3001
pnpm run worker:dev                     # background jobs
pnpm run collab:dev                     # collaboration server for docs, on port 3002
pnpm --filter @physalis/web run dev     # interface on http://localhost:5173
```

Sign in at `http://localhost:5173` as `dev@physalis.local`, with the `SEED_USER_PASSWORD` from your `.env` (the seed sets it only if the user has no password yet). To set another one:

```sh
pnpm run api:set-password dev@physalis.local
```

The seeded user's profile is in English; change it under **Settings › Account**.

To review screens with sample data, without an API or Docker:

```sh
VITE_DATA=mock pnpm --filter @physalis/web run dev
```

## Commands

| Command | What it does |
| :--- | :--- |
| `pnpm run check` | Typecheck, lint, unit tests with coverage, dependency boundaries, and the OpenAPI, dashboards, app icons and environment example checks |
| `pnpm run build` | Builds all packages with Turbo |
| `pnpm run typecheck` | TypeScript across the workspace |
| `pnpm run lint` | ESLint, with no warnings allowed |
| `pnpm run depcruise` | Import boundaries (`.dependency-cruiser.cjs`) |
| `pnpm run evals:run` | Search quality against a fixed corpus, compared with `packages/evals/baseline.json` (needs Docker) |
| `pnpm run dashboards:generate` | Regenerates the Grafana dashboards and alerts |
| `pnpm run app-icons:generate` | Regenerates the app icons, the web manifest and the theme colors |
| `pnpm run prod:env-example -- --check` | Checks `.env.prod.example` against `apps/ops/src/prod-variables.ts` |
| `pnpm run api:create-account` | Creates an account in the dev database |
| `pnpm run api:set-password` | Sets a password in the dev database |

The backup commands also run against the dev `.env`: `ops:generate-key <path>`, `ops:backup-now`, `ops:status`, `ops:restore-drill`, `ops:recover` and `ops:rotate-key`. Set `OPS_PG_TOOLS=docker` and `OPS_PG_CONTAINER=physalis-postgres-1` so that `pg_dump` matches PostgreSQL 18; the backup variables are read in `apps/ops/src/config.ts`.

## Tests and coverage

Coverage is required at 100% (lines, branches, functions and statements) in two scopes, listed in `coverage-scopes.json`. Only `main.ts` entry points are excluded, and `v8 ignore`, `c8 ignore` and `istanbul ignore` comments are not allowed.

| Kind | Command | Notes |
| :--- | :--- | :--- |
| Unit | `pnpm run test` | No Docker |
| Unit with coverage | `pnpm run test:coverage` | Part of `pnpm run check` |
| Integration | `pnpm run test:int` | Real PostgreSQL through Testcontainers; needs Docker |
| Integration with coverage | `pnpm run test:int:coverage` | Needs Docker |
| End to end | `pnpm --filter @physalis/web run e2e` | Playwright (Chromium) on a throwaway stack; needs Docker; forwards arguments such as `--grep` |
| Production check | `pnpm run prod:verify` | Builds throwaway `physalis-prod-verify-*` stacks; needs Docker |

## Database migrations

The schema lives in `packages/db` (Drizzle). Never edit or rename an applied SQL migration.

```sh
pnpm run db:generate    # new migration from the schema
pnpm run db:migrate     # apply pending migrations and install the queue schema
pnpm run db:seed        # synthetic data; repeating it changes nothing
```

One migration creates the `vector` extension, which requires a PostgreSQL superuser. Run migrations with `POSTGRES_USER`, even if the application processes use a restricted role.

## OpenAPI contract

The HTTP contract is generated into `apps/api/openapi.json`. After changing a route or a schema:

```sh
pnpm --filter @physalis/api run openapi:generate
pnpm run openapi:check
```

## Storybook and visual regression

Visual components, tokens and screens live in `packages/ui`.

```sh
pnpm --filter @physalis/ui run storybook     # http://localhost:6006
pnpm run build-storybook
```

Before editing `packages/ui`, take a baseline; afterwards, compare:

```sh
pnpm run visual:base
pnpm run visual:diff
```

`pnpm run test:visual` and `pnpm run test:visual:update` run the snapshot suite.

## Code conventions

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for the rules enforced by the checks and [architecture.md](architecture.md) for how the pieces fit together.

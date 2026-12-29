# Contributing to Physalis

This guide explains how the repository is organized, what the checks enforce and how to send a change.

## Before you start

- The project is maintained by one person. There is no promised response time.
- Open an issue before a large change, so the approach can be agreed first.
- Keep each pull request to one logical change.

## License of contributions

Physalis is under the [Apache License 2.0](LICENSE). Contributions are accepted under the same license, as described in its section 5. There is no contributor license agreement.

## Getting started

Setup, commands and tests are in [docs/en/development.md](docs/en/development.md). The quick verification is:

```sh
pnpm install --frozen-lockfile
pnpm run check
```

## Language

- English: code, file and folder names, test titles, log and error messages, scripts, environment variables, routes and URLs, the OpenAPI spec, MCP tools, CLI output and CI.
- Interface: English (default) and Brazilian Portuguese. Texts come from `packages/i18n`; English defines the keys and Portuguese is always complete. A file that imports the package writes no text of its own (lint rule `physalis/no-loose-text`). See [packages/i18n/README.md](packages/i18n/README.md).

## Code rules

Enforced by `eslint.config.js` and `tsconfig.base.json`:

- No `as` type casts (only `as const`). Use `satisfies`, narrowing or a Zod `parse()`.
- No `@ts-ignore`, no `eslint-disable` and no coverage-ignore comments.
- No comments in the code: names explain it, and `docs/en/` keeps the decisions. The exceptions are what a tool reads and the prop descriptions that Storybook shows.
- Exhaustive `switch` and no floating promises.
- Erasable syntax only: no `enum`, no runtime `namespace`, no tsconfig `paths`. Use the `imports` field of `package.json` for aliases.
- Data crossing a boundary (HTTP, jobs, MCP, model output, JSON columns, environment) is validated with Zod schemas from `packages/contracts`.
- Dependencies use exact versions. Do not add exceptions to the minimum publish age in `pnpm-workspace.yaml`, and do not allow new build scripts in `allowBuilds`.

### Generated files

Regenerate these after changing their source, or `pnpm run check` fails:

- API routes or schemas: `pnpm --filter @physalis/api run openapi:generate`
- Telemetry spans or metrics: `pnpm run dashboards:generate`
- Brand mark or color tokens: `pnpm run app-icons:generate`
- Production environment variables: `pnpm run prod:env-example`

### Interface and web app

- `packages/ui` owns everything visual: tokens, components, screens and Storybook. Its layers import only downward (`lib`, `components`, `domain`, `patterns`, `screens`). The `physalis/tokens-only` rule rejects arbitrary and default-palette values.
- `packages/ui` does not import the router or anything from `apps/`; links go through `AppLink`.
- `apps/web` wires data into screens. It has no `className`, `style`, CSS of its own or visual libraries (`physalis/no-visual-in-app`).
- A change to `packages/ui` needs a visual review: `pnpm run visual:base` before editing, `pnpm run visual:diff` afterwards, and a look at each image in `packages/ui/.visual/diff/`.

## Boundaries

`pnpm run depcruise` enforces the import rules in `.dependency-cruiser.cjs`. The main ones:

- No circular imports; `contracts` imports no other workspace package.
- Only `core`, `db` and `testing` reach the database; the frontend never imports `core`, `db` or `ai`.
- Editor libraries stay out of the backend packages, except in `apps/collab`.
- Core modules are layered and import each other through their `index.ts`; domain code does no I/O.
- API modules do not import each other, and the platform does not import modules.
- In the web app, `src/api` does not import `src/data`, and routes reach data only through `src/data/hooks.ts`.
- `i18n` is imported only by `ui` and `apps/web`.

## Tests

- 100% coverage (lines, branches, functions, statements) in the unit and integration scopes listed in `coverage-scopes.json`. A new file in a measured package must be matched there.
- Only `main.ts` entry points are excluded; they only wire dependencies.
- PostgreSQL, drivers and pg-boss are not mocked.
- Behavior changes in the backend come with unit and integration tests.
- Every core write takes an idempotency key.
- End-to-end tests wait for elements or responses, never for a fixed time.
- Test titles carry ids such as `[area:slug]`. Keep existing ones; give new tests an English slug.

## Pull request checklist

- [ ] Code and messages are in English; interface texts are in `packages/i18n`, in both languages.
- [ ] No `as` casts (except `as const`), `@ts-ignore`, `eslint-disable` or coverage-ignore comments.
- [ ] `pnpm run check` passes.
- [ ] `pnpm run test:int:coverage` passes (backend, database or queue changes).
- [ ] `pnpm --filter @physalis/web run e2e` passes (web flows).
- [ ] Visual differences reviewed (`packages/ui` changes).
- [ ] Generated files updated.
- [ ] No applied SQL migration was edited; new dependencies use exact versions.
- [ ] Documentation updated if behavior changed.

Never commit secrets or real data: development and tests use synthetic data only. If a change touches authentication, agent permissions, encryption, uploads or external integrations, say so in the pull request. Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in an issue.

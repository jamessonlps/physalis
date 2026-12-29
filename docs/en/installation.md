# Installing and running Physalis

This guide covers running Physalis for daily use with Docker Compose (the `physalis-prod` project, defined in `infra/prod/`). The published ports listen on `127.0.0.1` only.

For running from source (API, worker, collaboration server, web app and tests), see [development.md](development.md).

## Requirements

| Component | Version or requirement |
| :--- | :--- |
| Node.js | `>=24.11.1 <25.0.0` (`.nvmrc` pins major `24`); the `prod:*` commands run small scripts on the host |
| pnpm | `12.15.0` (`packageManager` in the root `package.json`) |
| Docker | Docker Engine, OrbStack or Docker Desktop, with Docker Compose |
| Operating system | Linux, macOS, or Windows through WSL (Git Bash, MSYS and Cygwin are refused) |
| Host user | the backup containers read the master key as UID `1000` (see [Common issues](#common-issues)) |

Memory: the `mem_limit` values in `infra/prod/compose.yml` add up to 3,104 MiB for the running services (3,744 MiB while the one-shot `migrate` and `seaweedfs-init` containers run). Observability, on by default, adds a 2 GiB cap for Grafana.

## Quick start

Run all commands from the repository root. On Windows, clone the repository inside the WSL file system, not under `/mnt/c`.

### 1. Install dependencies

```sh
pnpm install --frozen-lockfile
```

### 2. Create `.env.prod`

```sh
cp .env.prod.example .env.prod
chmod 600 .env.prod
```

`.env.prod.example` is generated from `apps/ops/src/prod-variables.ts` and contains the production defaults. Secrets are empty and are generated in the next step. Optional integrations are commented out. Every variable is described in [configuration.md](configuration.md).

### 3. Generate the master key and the secrets

```sh
pnpm run prod:paths   # optional: prints the backup folder, the key path and the observability flag
pnpm run prod:keys
```

`prod:keys` creates the backup master key (32 bytes, mode `0600`, in a folder with mode `0700`) and fills these values in `.env.prod`, without overwriting existing ones and without printing them:

- `POSTGRES_PASSWORD`
- `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` (it fails if only one of the two is set)
- `SECRETS_KEY`, which encrypts the AI provider keys and the GitHub token saved through the interface
- `GRAFANA_ADMIN_PASSWORD`

Copy these to a password manager now:

- The master key file (its path is printed by `pnpm run prod:paths`). Without it, backups cannot be decrypted.
- `POSTGRES_PASSWORD`. The database volume keeps the password it was created with.
- `SECRETS_KEY`. If it is lost or changed, the keys saved through the interface become unreadable.

### 4. Start the stack

```sh
pnpm run prod:up
```

This generates any missing secret in `.env.prod` (never the master key), checks that the master key exists and that the Postgres cluster uses the `builtin` locale provider, builds the images, starts the services (including Grafana) and waits for the healthchecks.

Open `http://127.0.0.1:8080`. Use the same host name every time (`127.0.0.1` or `localhost`), because the browser keeps cookies per origin.

### 5. Create the first account

Open `http://127.0.0.1:8080/first-access` (it works only while the database has no user), or run:

```sh
pnpm run prod:account -- --email you@example.com --name "Your Name" --workspace "Personal"
```

Passwords have 12 to 1024 characters. To change a password from the terminal:

```sh
pnpm run prod:password -- you@example.com
pnpm run prod:password -- you@example.com --keep-tokens
```

Changing the password ends the login sessions and revokes agent connections; with `--keep-tokens`, only the login sessions end. Both `prod:account` and `prod:password` accept `--password-stdin`.

The interface is available in English (the default) and Brazilian Portuguese. Before sign-in it follows the browser language; afterwards it follows the profile, changed under **Settings › Account**.

### 6. Check backups and services

The `backup` service takes the first backup when it starts and runs a restore drill after it. Check with:

```sh
pnpm run prod:status
```

## Ports

Only two ports are published, both on `127.0.0.1`:

| Service | Variable | Default | What it serves |
| :--- | :--- | :--- | :--- |
| `web` (Caddy) | `APP_PORT` | `8080` | Interface, `/api/*`, `/mcp`, `/oauth/*`, `/.well-known/oauth-*`, `/collab` |
| `lgtm` (Grafana) | `PROD_GRAFANA_PORT` | `3300` | Dashboards and alerts (user `admin`) |

Postgres, the API, the collaboration server and SeaweedFS have no published port.

## Where data and keys live

### Docker volumes (project `physalis-prod`)

| Volume | Contents |
| :--- | :--- |
| `data_postgres` | PostgreSQL 18 with `pgvector` |
| `data_seaweedfs` | Attachments (S3 storage). Not backed up as a volume: backups copy the attachments through S3 |
| `data_lgtm` | Grafana metrics, logs and traces (7 days) |
| `work_backup`, `work_migrate` | Scratch space for the backup and migration containers |

### Host paths

`pnpm run prod:paths` prints the effective paths. Set `BACKUP_HOST_DIR` or `BACKUP_KEY_FILE` in `.env.prod` to change them.

| System | Default `BACKUP_HOST_DIR` | Default `BACKUP_KEY_FILE` |
| :--- | :--- | :--- |
| macOS | `~/Physalis/backups` | `~/.config/physalis/prod/master-key` |
| Linux | `~/Physalis/backups` | `${XDG_CONFIG_HOME:-~/.config}/physalis/prod/master-key` |
| WSL | `Physalis/backups` in the Windows profile folder (`~/Physalis/backups`, with a warning, if it cannot be found) | `${XDG_CONFIG_HOME:-~/.config}/physalis/prod/master-key` |

The script refuses:

- relative paths, and paths with `.` or `..`;
- a master key under `/mnt/`, also through a link;
- a backup folder that is `/` or your whole home folder;
- a master key inside the backup folder, or a backup folder inside the key's folder.

To keep a copy off the machine, point `BACKUP_HOST_DIR` to a folder synced to the cloud. You can then pick a subfolder under **Settings › Backup**.

## Updating

After pulling new commits:

```sh
pnpm run prod:update
```

It generates missing secrets, checks the master key and the Postgres locale provider, rebuilds the images and restarts the stack. Before applying pending database or queue migrations, the `migrate` container takes a `pre_migration` backup. At the end the command prints the `pg_dump` version, whose major must be `18`.

To stop without deleting volumes, and to follow logs:

```sh
pnpm run prod:stop
pnpm run prod:logs
pnpm run prod:logs -- api
```

## Backup, restore and key rotation

Backups are encrypted with AES-256-GCM using the master key. The scheduler writes a database dump (`.phsbk`), a manifest next to it and encrypted copies of the attachments to the configured folder or S3 bucket. Retention keeps 30 daily, 10 pre-migration and 10 manual backups.

```sh
pnpm run prod:backup          # backup now; exits with 3 if another operation holds the lock
pnpm run prod:restore-drill   # restores the latest backup into a temporary database and checks it
```

### Key rotation

```sh
pnpm run prod:rotate-key
```

It creates `<BACKUP_KEY_FILE>.new`, re-encrypts the destination with it, runs a restore drill with the new key, keeps the old key as `<BACKUP_KEY_FILE>.old-<date>`, puts the new one in place and recreates the `backup` container. Save the new key in your password manager.

If it is interrupted or fails, run `pnpm run prod:rotate-key` again: it reuses the `.new` key and resumes. Do not run `prod:restore-drill` in that state.

### Replacing the Postgres volume

`prod:up` and `prod:update` refuse a Postgres volume that does not use the builtin locale provider, because the text indexes would be out of order on the current image. A backup is a logical dump, so restoring it into a new volume rebuilds them:

1. Run `pnpm run prod:backup` and check with `pnpm run prod:status` that it is recent and `ok`.
2. Check that you have the master key and that the backup folder opens. Without them, step 5 cannot restore.
3. Run `pnpm run prod:stop`.
4. Run `docker volume rm physalis-prod_data_postgres`. This deletes the database, so only do it after steps 1 and 2.
5. Run `pnpm run prod:recover`, and then `pnpm run prod:up`.

### Disaster recovery

You need the master key, the backup files (folder or S3 bucket) and an empty database.

1. Create `.env.prod` and write your saved master key to `BACKUP_KEY_FILE` (mode `0600`).
2. Point `BACKUP_HOST_DIR` to the backup folder, or fill the `RECOVER_S3_*` variables to read from S3.
3. Do not run `prod:up` first: the migration would create tables, and recovery refuses a database that is not empty (`database_not_empty`). If you already did, run `pnpm run prod:stop` and then `docker volume rm physalis-prod_data_postgres`, only when that database holds nothing you need.
4. Recover:

```sh
pnpm run prod:recover                                 # latest backup in the folder
pnpm run prod:recover -- --destination s3             # latest backup from RECOVER_S3_*
pnpm run prod:recover -- --file <name.phsbk>          # a specific file
pnpm run prod:recover -- --subfolder <subfolder>      # a subfolder of BACKUP_HOST_DIR
```

5. Start and check:

```sh
pnpm run prod:up
pnpm run prod:status
```

Sign in with your previous password and use **Validate access** under **Settings › Backup**.

## AI (optional)

AI stays off until a provider has a key. Add keys in one of two places:

- **Settings › AI**: stored encrypted in the database with `SECRETS_KEY`; they take precedence over the environment and apply on the next call.
- `.env.prod`: uncomment the variables and run `pnpm run prod:update`.

| Variable | Purpose |
| :--- | :--- |
| `AI_PROVIDER` | `auto` (default), `anthropic`, `openai`, `google` or `ollama` |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY` | Cloud provider keys |
| `OLLAMA_BASE_URL` | Ollama address reachable from the containers, such as `http://host.docker.internal:11434` |
| `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` | Optional gateway or proxy |
| `AI_DAILY_LIMIT_USD` | Daily spending cap (default `5`) |
| `AI_LIMIT_ANTHROPIC_USD`, `AI_LIMIT_OPENAI_USD`, `AI_LIMIT_GOOGLE_USD`, `AI_LIMIT_OLLAMA_USD` | Optional cap per provider |
| `AI_MAX_IN_FLIGHT`, `AI_MAX_STEPS`, `AI_CALL_TIMEOUT_SECONDS` | Simultaneous calls (`3`), tool steps (`8`), timeout in seconds (`120`) |
| `AI_APP_MODEL`, `AI_APP_LOCAL_MODEL` | Model of the chat and AI actions (`provider/model`), cloud and local |
| `AI_EMBEDDING_MODEL`, `AI_EMBEDDING_LOCAL_MODEL` | Embedding models (`provider/model`). Without them, search matches words only |

Spaces marked **Local only** are not sent to cloud models and are not visible to agents over MCP.

## GitHub and Google sign-in (optional)

- Pull requests linked to tasks show their status after you add a personal access token under **Settings › GitHub**. It is encrypted with `SECRETS_KEY` and read by the worker.
- Google sign-in turns on when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. Register `<origin>/api/auth/google/callback` with Google, for example `http://127.0.0.1:8080/api/auth/google/callback`. It does not create accounts.

## Connecting an agent over MCP

The MCP server is at `http://127.0.0.1:<APP_PORT>/mcp`. Requests to `/mcp` that carry an `Origin` header are refused, so browsers cannot call it.

An agent connects through a **connection**, which has write permissions (none means read-only), places (the whole workspace, or spaces, folders and lists) and an expiration. Its writes are grouped in work periods that you can review and undo; a period closes after 30 minutes without writes.

### OAuth 2.1

```sh
claude mcp add --scope user --transport http physalis http://127.0.0.1:8080/mcp
```

In Claude Code, run `/mcp`, select `physalis` and authenticate. The browser opens a Physalis screen where you set the connection name, permissions and places. The permissions start with what the app asked for (read-only if it asked for none). The authorization request expires after 10 minutes.

### Token

Open **Settings › Connections › Create connection**, choose permissions, places and expiration (30, 90 or 365 days, or none; 90 by default) and copy the `psp_...` token, shown once.

```sh
claude mcp add --scope user --transport http physalis http://127.0.0.1:8080/mcp --header "Authorization: Bearer <psp_...>"
```

The screen also shows ready-made setup for Codex, Gemini CLI, OpenBot and clients that use the `mcpServers` format.

Revoking a connection under **Settings › Connections** cuts off its access.

## Observability

Observability is on by default: `prod:up` and `prod:update` start Grafana (`grafana/otel-lgtm`) with the dashboards and alerts in `infra/observability/grafana/`. Open `http://127.0.0.1:3300` as `admin`, with the password in `GRAFANA_ADMIN_PASSWORD`. The dashboards and the Grafana interface are in English (`GF_USERS_DEFAULT_LANGUAGE` in the compose file changes the interface language).

To turn it off, set `OBSERVABILITY_ENABLED=false` in `.env.prod` and run `pnpm run prod:up`. To turn it on on demand afterwards:

```sh
pnpm run prod:diagnostics
```

The dashboards, the alerts and what to do for each one are in [observability.md](observability.md).

Model calls can also be traced in Langfuse, with metadata only, when `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are both set.

## Common issues

- **Missing `.env.prod` or S3 credentials:** copy `.env.prod.example` to `.env.prod` and run `pnpm run prod:keys`.
- **Host UID other than 1000:** the `migrate` and `backup` containers read the `0600` master key as UID `1000`. Add `user: "${UID}:${GID}"` to those two services in `infra/prod/compose.yml` (with `UID` and `GID` exported or set in `.env.prod`) and give that UID ownership of the `work_migrate` and `work_backup` volumes.
- **Master key refused on WSL:** it must be on the Linux file system, not under `/mnt/`.
- **A command exits with code 3:** another backup, restore drill or rotation is running. Wait and retry.
- **`database_not_empty` on recovery:** recovery only restores into an empty database.
- **`objects_storage_unavailable`:** `seaweedfs` is down or the `S3_*` variables are missing.
- **`wrong_key` after a rotation:** a previous rotation did not finish. Run `pnpm run prod:rotate-key` again.
- **Login blocked:** five wrong passwords in a row for the same email within 15 minutes block that email for 5 minutes.

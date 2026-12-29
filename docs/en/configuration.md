# Configuration

The daily use environment reads only `.env.prod`, at the root of the repository. Copy `.env.prod.example` to `.env.prod` and run `pnpm run prod:keys`: it generates the secrets marked as generated below. Everything else has a default or is optional, so leave a line commented out to keep the default.

The development environment uses `.env`, described in [development.md](development.md).

## Access

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `MCP_RATE_LIMIT_PER_MINUTE` | `120` | Requests per minute per MCP token (above that, 429). |
| `MCP_RESPONSE_TOKEN_LIMIT` | `8000` | Maximum size of an MCP tool response, in estimated tokens (the rest comes through a cursor). |

## Database

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `POSTGRES_PASSWORD` | generated | Postgres password (24 bytes in hexadecimal, letters and numbers only: it goes inside the database URL, with nothing to escape). Keep a copy in the password manager: the database volume keeps the password it was born with, and losing this line makes it inaccessible. |
| `POSTGRES_USER` | `physalis` | Postgres user. |
| `POSTGRES_DB` | `physalis` | Database name. |

## Storage

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `S3_BUCKET` | `physalis-attachments` | Name of the attachments bucket (created by prod:up if missing). Changing it points the app to another bucket: the objects of the old one stay where they are. |
| `S3_ACCESS_KEY_ID` | generated | S3 user (letters and numbers only). Do not write it by hand and keep a copy in the password manager. Without both credentials, compose refuses to start. |
| `S3_SECRET_ACCESS_KEY` | generated | S3 password (letters and numbers only), generated together with the user. |

## Backup

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `BACKUP_HOST_DIR` | per system | Backups root, on the computer. Default per system: see pnpm run prod:paths (macOS and Linux: ~/Physalis/backups; WSL: the Windows profile folder). A folder synced with the cloud (OneDrive, Google Drive) takes the copy off the machine. Absolute path; the folder is created if missing. |
| `BACKUP_KEY_FILE` | per system | Backup master key file, on the Linux file system (never in /mnt/c: Windows does not keep the 0600 mode), outside the backups root. Absolute path. Default per system: see pnpm run prod:paths (macOS: ~/.config/physalis/prod/master-key; Linux and WSL: ${XDG_CONFIG_HOME:-~/.config}/physalis/prod/master-key). pnpm run prod:keys creates it; keep a copy in the password manager. The container reads the file as uid 1000; if your user is not 1000 (id -u), see [installation.md](installation.md#common-issues). |
| `RECOVER_S3_ENDPOINT` |  | Recovery through S3 (pnpm run prod:recover -- --destination s3), only in disaster recovery, with the credentials kept in the password manager. Address of the backups S3. |
| `RECOVER_S3_REGION` |  | Region of the backups bucket. |
| `RECOVER_S3_BUCKET` |  | Name of the backups bucket. |
| `RECOVER_S3_PREFIX` |  | Prefix of the backups inside the bucket. |
| `RECOVER_S3_FORCE_PATH_STYLE` |  | true when the address uses the path instead of the subdomain. |
| `RECOVER_S3_ACCESS_KEY_ID` |  | User of the backups bucket. |
| `RECOVER_S3_SECRET_ACCESS_KEY` |  | Password of the backups bucket. |

## AI

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `SECRETS_KEY` | generated | Secrets key: 32 bytes in base64 that encrypt, in the database, the AI keys registered through the interface. Keep a copy in the password manager: losing or changing it makes the stored AI keys unreadable (register them again). |
| `AI_PROVIDER` | `auto` | AI provider: auto uses the first one with a key; also accepts anthropic, openai, google or ollama. |
| `ANTHROPIC_API_KEY` |  | Claude (Anthropic) key: turns the provider on. |
| `OPENAI_API_KEY` |  | OpenAI key: turns the provider on. |
| `GOOGLE_GENERATIVE_AI_API_KEY` |  | Gemini (Google) key: turns the provider on. |
| `OLLAMA_BASE_URL` |  | Ollama (local model) runs on your machine, not in the container: use the address the container can reach. |
| `ANTHROPIC_BASE_URL` |  | Claude gateway or proxy; empty uses the provider own address. |
| `OPENAI_BASE_URL` |  | OpenAI gateway or proxy; empty uses the provider own address. |
| `AI_DAILY_LIMIT_USD` | `5` | Spending cap per day, in dollars, summing the providers. |
| `AI_LIMIT_ANTHROPIC_USD` |  | Daily cap for Claude only, in dollars, for those who stay out of the general cap. |
| `AI_LIMIT_OPENAI_USD` |  | Daily cap for OpenAI only, in dollars. |
| `AI_LIMIT_GOOGLE_USD` |  | Daily cap for Gemini only, in dollars. |
| `AI_LIMIT_OLLAMA_USD` |  | Daily cap for Ollama only, in dollars. |
| `AI_MAX_IN_FLIGHT` | `3` | Simultaneous model calls per provider. |
| `AI_MAX_STEPS` | `8` | Steps of a response with tools. |
| `AI_CALL_TIMEOUT_SECONDS` | `120` | Deadline of a model call, in seconds. |
| `AI_EMBEDDING_MODEL` |  | Cloud embedding model (provider/model): turns on search by meaning (the semantic one) and content indexing. It does not turn on by itself because it sends the text to the provider, at a cost, and needs its key. |
| `AI_EMBEDDING_LOCAL_MODEL` |  | Local embedding model (provider/model, on Ollama): search by meaning without sending text out, for content marked as local only ("Local only"). |
| `AI_APP_MODEL` |  | Model of the AI actions and of the chat in the cloud (provider/model). Empty uses the catalog default (Claude Haiku 5.5, with the Claude key); it can also be chosen in the "Settings > AI" screen. |
| `AI_APP_LOCAL_MODEL` |  | Local model of the AI actions and of the chat (provider/model, on Ollama). |

## Google login

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `GOOGLE_CLIENT_ID` |  | Turns on the Google login, together with the secret below (both or neither). Register with Google the return URL <origin>/api/auth/google/callback, for example http://127.0.0.1:8080/api/auth/google/callback (the origin is the interface one, with the APP_PORT port). |
| `GOOGLE_CLIENT_SECRET` |  | Google login secret. |

## Observability

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `OBSERVABILITY_ENABLED` | `true` | Starts Grafana with the dashboards and alerts and turns on the telemetry of every service (API, worker, collab and the scheduler). false turns it off. |
| `GRAFANA_ADMIN_PASSWORD` | generated | Password of the Grafana admin user (24 letters and numbers), at http://127.0.0.1:<PROD_GRAFANA_PORT>. Read the value here. |
| `LANGFUSE_PUBLIC_KEY` |  | Langfuse: only the model-call spans, only with metadata. Turns on only with both keys. |
| `LANGFUSE_SECRET_KEY` |  | Langfuse secret key. |
| `LANGFUSE_BASE_URL` |  | Langfuse address. |

## Ports

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `APP_PORT` | `8080` | The interface port: open http://127.0.0.1:8080 (or http://localhost:8080). Changed the port? The API accepts the new origin by itself (ALLOWED_ORIGINS comes from this variable). |
| `PROD_GRAFANA_PORT` | `3300` | The Grafana port. |

## Advanced

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `API_VALIDATE_RESPONSES` | `false` | Checks each API response against the contract. false in production (it costs CPU on every response); the restore drill turns its own on by itself. |

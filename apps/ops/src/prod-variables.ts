export const PROD_GROUPS = ['Access', 'Database', 'Storage', 'Backup', 'AI', 'Google login', 'Observability', 'Ports', 'Advanced'] as const;
export type ProdGroup = (typeof PROD_GROUPS)[number];

export const PROD_KINDS = ['generated', 'default', 'optional', 'internal'] as const;
export type ProdKind = (typeof PROD_KINDS)[number];

export interface ProdVariable {
  readonly name: string;
  readonly group: ProdGroup;
  readonly kind: ProdKind;
  readonly defaultValue: string;
  readonly example: string;
  readonly description: readonly string[];
}

function variable(
  name: string,
  group: ProdGroup,
  kind: ProdKind,
  defaultValue: string,
  description: readonly string[],
  example = '',
): ProdVariable {
  return { name, group, kind, defaultValue, example, description };
}

export const PROD_GROUP_INTROS: Readonly<Record<ProdGroup, readonly string[]>> = {
  Access: ['Claude Code talks to Physalis through MCP, at http://127.0.0.1:<APP_PORT>/mcp, with a token created in the interface.'],
  Database: ['The compose Postgres, with no published port. A database that already exists keeps its own password.'],
  Storage: ['The S3 of the attachments (the compose SeaweedFS, with no published port).'],
  Backup: ['Where the backups and the key that encrypts them live. The copy leaves the machine from day one (docs/en/installation.md).'],
  AI: [
    'Providers, budget and privacy (optional). Each provider is only available with its own key, and the "Settings > AI" screen shows what is missing.',
    'The keys can also be registered in the "Settings > AI" screen: they are encrypted in the database with SECRETS_KEY and take precedence over the ones here.',
    'The ones here exist only in this file, never in a log, span or API response. Uncomment and fill in only the ones you will use.',
  ],
  'Google login': ['Optional. Empty or missing means off.'],
  Observability: [
    'Grafana (LGTM) with the Physalis dashboards and alerts starts together with prod:up and prod:update, and the telemetry of every service stays on.',
    'Each process has its own service name in the traces (physalis-api, physalis-worker...): do not set OTEL_SERVICE_NAME here.',
    'Whoever turned it off with OBSERVABILITY_ENABLED=false turns it on on demand with pnpm run prod:diagnostics.',
  ],
  Ports: ['The only published ports, on 127.0.0.1 only.'],
  Advanced: ['Almost nobody changes these.'],
};

export const PROD_VARIABLES: readonly ProdVariable[] = [
  variable('MCP_RATE_LIMIT_PER_MINUTE', 'Access', 'default', '120', ['Requests per minute per MCP token (above that, 429).']),
  variable('MCP_RESPONSE_TOKEN_LIMIT', 'Access', 'default', '8000', ['Maximum size of an MCP tool response, in estimated tokens (the rest comes through a cursor).']),

  variable('POSTGRES_PASSWORD', 'Database', 'generated', '', [
    'Postgres password (24 bytes in hexadecimal, letters and numbers only: it goes inside the database URL, with nothing to escape).',
    'Keep a copy in the password manager: the database volume keeps the password it was born with, and losing this line makes it inaccessible.',
  ]),
  variable('POSTGRES_USER', 'Database', 'default', 'physalis', ['Postgres user.']),
  variable('POSTGRES_DB', 'Database', 'default', 'physalis', ['Database name.']),

  variable('S3_BUCKET', 'Storage', 'default', 'physalis-attachments', [
    'Name of the attachments bucket (created by prod:up if missing).',
    'Changing it points the app to another bucket: the objects of the old one stay where they are.',
  ]),
  variable('S3_ACCESS_KEY_ID', 'Storage', 'generated', '', [
    'S3 user (letters and numbers only).',
    'Do not write it by hand and keep a copy in the password manager.',
    'Without both credentials, compose refuses to start.',
  ]),
  variable('S3_SECRET_ACCESS_KEY', 'Storage', 'generated', '', ['S3 password (letters and numbers only), generated together with the user.']),

  variable(
    'BACKUP_HOST_DIR',
    'Backup',
    'default',
    '',
    [
      'Backups root, on the computer. Default per system: see pnpm run prod:paths (macOS and Linux: ~/Physalis/backups; WSL: the Windows profile folder).',
      'A folder synced with the cloud (OneDrive, Google Drive) takes the copy off the machine. Absolute path; the folder is created if missing.',
    ],
    '/mnt/c/Users/<you>/OneDrive/Physalis/backups',
  ),
  variable(
    'BACKUP_KEY_FILE',
    'Backup',
    'default',
    '',
    [
      'Backup master key file, on the Linux file system (never in /mnt/c: Windows does not keep the 0600 mode), outside the backups root. Absolute path.',
      'Default per system: see pnpm run prod:paths (macOS: ~/.config/physalis/prod/master-key; Linux and WSL: ${XDG_CONFIG_HOME:-~/.config}/physalis/prod/master-key).',
      'pnpm run prod:keys creates it; keep a copy in the password manager.',
      'The container reads the file as uid 1000; if your user is not 1000 (id -u), see docs/en/installation.md.',
    ],
    '/home/<you>/.config/physalis/prod/master-key',
  ),
  variable('RECOVER_S3_ENDPOINT', 'Backup', 'optional', '', ['Recovery through S3 (pnpm run prod:recover -- --destination s3), only in disaster recovery, with the credentials kept in the password manager.', 'Address of the backups S3.'], 'https://s3.example.test'),
  variable('RECOVER_S3_REGION', 'Backup', 'optional', '', ['Region of the backups bucket.'], 'auto'),
  variable('RECOVER_S3_BUCKET', 'Backup', 'optional', '', ['Name of the backups bucket.'], 'my-bucket'),
  variable('RECOVER_S3_PREFIX', 'Backup', 'optional', '', ['Prefix of the backups inside the bucket.'], 'physalis/'),
  variable('RECOVER_S3_FORCE_PATH_STYLE', 'Backup', 'optional', '', ['true when the address uses the path instead of the subdomain.'], 'false'),
  variable('RECOVER_S3_ACCESS_KEY_ID', 'Backup', 'optional', '', ['User of the backups bucket.'], 'example-access-key-id'),
  variable('RECOVER_S3_SECRET_ACCESS_KEY', 'Backup', 'optional', '', ['Password of the backups bucket.'], 'example-secret'),

  variable('SECRETS_KEY', 'AI', 'generated', '', [
    'Secrets key: 32 bytes in base64 that encrypt, in the database, the AI keys registered through the interface.',
    'Keep a copy in the password manager: losing or changing it makes the stored AI keys unreadable (register them again).',
  ]),
  variable('AI_PROVIDER', 'AI', 'default', 'auto', ['AI provider: auto uses the first one with a key; also accepts anthropic, openai, google or ollama.']),
  variable('ANTHROPIC_API_KEY', 'AI', 'optional', '', ['Claude (Anthropic) key: turns the provider on.']),
  variable('OPENAI_API_KEY', 'AI', 'optional', '', ['OpenAI key: turns the provider on.']),
  variable('GOOGLE_GENERATIVE_AI_API_KEY', 'AI', 'optional', '', ['Gemini (Google) key: turns the provider on.']),
  variable(
    'OLLAMA_BASE_URL',
    'AI',
    'optional',
    '',
    ['Ollama (local model) runs on your machine, not in the container: use the address the container can reach.'],
    'http://host.docker.internal:11434',
  ),
  variable('ANTHROPIC_BASE_URL', 'AI', 'optional', '', ['Claude gateway or proxy; empty uses the provider own address.']),
  variable('OPENAI_BASE_URL', 'AI', 'optional', '', ['OpenAI gateway or proxy; empty uses the provider own address.']),
  variable('AI_DAILY_LIMIT_USD', 'AI', 'default', '5', ['Spending cap per day, in dollars, summing the providers.']),
  variable('AI_LIMIT_ANTHROPIC_USD', 'AI', 'optional', '', ['Daily cap for Claude only, in dollars, for those who stay out of the general cap.']),
  variable('AI_LIMIT_OPENAI_USD', 'AI', 'optional', '', ['Daily cap for OpenAI only, in dollars.']),
  variable('AI_LIMIT_GOOGLE_USD', 'AI', 'optional', '', ['Daily cap for Gemini only, in dollars.']),
  variable('AI_LIMIT_OLLAMA_USD', 'AI', 'optional', '', ['Daily cap for Ollama only, in dollars.']),
  variable('AI_MAX_IN_FLIGHT', 'AI', 'default', '3', ['Simultaneous model calls per provider.']),
  variable('AI_MAX_STEPS', 'AI', 'default', '8', ['Steps of a response with tools.']),
  variable('AI_CALL_TIMEOUT_SECONDS', 'AI', 'default', '120', ['Deadline of a model call, in seconds.']),
  variable(
    'AI_EMBEDDING_MODEL',
    'AI',
    'optional',
    '',
    [
      'Cloud embedding model (provider/model): turns on search by meaning (the semantic one) and content indexing.',
      'It does not turn on by itself because it sends the text to the provider, at a cost, and needs its key.',
    ],
    'openai/text-embedding-3-small',
  ),
  variable(
    'AI_EMBEDDING_LOCAL_MODEL',
    'AI',
    'optional',
    '',
    ['Local embedding model (provider/model, on Ollama): search by meaning without sending text out, for content marked as local only ("Local only").'],
    'ollama/nomic-embed-text',
  ),
  variable(
    'AI_APP_MODEL',
    'AI',
    'optional',
    '',
    ['Model of the AI actions and of the chat in the cloud (provider/model). Empty uses the catalog default (Claude Haiku 5.5, with the Claude key); it can also be chosen in the "Settings > AI" screen.'],
    'anthropic/claude-haiku-5-5',
  ),
  variable('AI_APP_LOCAL_MODEL', 'AI', 'optional', '', ['Local model of the AI actions and of the chat (provider/model, on Ollama).'], 'ollama/llama3.1'),

  variable('GOOGLE_CLIENT_ID', 'Google login', 'optional', '', [
    'Turns on the Google login, together with the secret below (both or neither).',
    'Register with Google the return URL <origin>/api/auth/google/callback, for example http://127.0.0.1:8080/api/auth/google/callback (the origin is the interface one, with the APP_PORT port).',
  ]),
  variable('GOOGLE_CLIENT_SECRET', 'Google login', 'optional', '', ['Google login secret.']),

  variable('OBSERVABILITY_ENABLED', 'Observability', 'default', 'true', [
    'Starts Grafana with the dashboards and alerts and turns on the telemetry of every service (API, worker, collab and the scheduler). false turns it off.',
  ]),
  variable('GRAFANA_ADMIN_PASSWORD', 'Observability', 'generated', '', [
    'Password of the Grafana admin user (24 letters and numbers), at http://127.0.0.1:<PROD_GRAFANA_PORT>.',
    'Read the value here.',
  ]),
  variable('LANGFUSE_PUBLIC_KEY', 'Observability', 'optional', '', ['Langfuse: only the model-call spans, only with metadata. Turns on only with both keys.']),
  variable('LANGFUSE_SECRET_KEY', 'Observability', 'optional', '', ['Langfuse secret key.']),
  variable('LANGFUSE_BASE_URL', 'Observability', 'optional', '', ['Langfuse address.'], 'https://cloud.langfuse.com'),
  variable('PROD_TELEMETRY', 'Observability', 'internal', 'false', ['Set by prod.sh: telemetry on while Grafana is up.']),

  variable('APP_PORT', 'Ports', 'default', '8080', [
    'The interface port: open http://127.0.0.1:8080 (or http://localhost:8080).',
    'Changed the port? The API accepts the new origin by itself (ALLOWED_ORIGINS comes from this variable).',
  ]),
  variable('PROD_GRAFANA_PORT', 'Ports', 'default', '3300', ['The Grafana port.']),

  variable('API_VALIDATE_RESPONSES', 'Advanced', 'default', 'false', [
    'Checks each API response against the contract. false in production (it costs CPU on every response); the restore drill turns its own on by itself.',
  ]),
];

export function variablesOf(group: ProdGroup): readonly ProdVariable[] {
  return PROD_VARIABLES.filter((item) => item.group === group);
}

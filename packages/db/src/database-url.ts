export class DatabaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseUrlError';
  }
}

export function readDatabaseUrl(env: Readonly<Record<string, string | undefined>>): string {
  const value = env['DATABASE_URL'];
  if (value === undefined || value.trim() === '') {
    throw new DatabaseUrlError('DATABASE_URL is not set: copy .env.example to .env.');
  }
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol !== 'postgres:' && url?.protocol !== 'postgresql:') {
    throw new DatabaseUrlError('DATABASE_URL must be a postgres:// or postgresql:// URL.');
  }
  return value;
}

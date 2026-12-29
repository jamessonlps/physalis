import { createSecretsKey, type SecretsKey } from './secret-box.ts';

export const SECRETS_KEY_ENV = 'SECRETS_KEY';

const BASE64_32_BYTES = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

export class SecretsKeyEnvError extends Error {
  override readonly name = 'SecretsKeyEnvError';

  constructor() {
    super(`invalid variable: ${SECRETS_KEY_ENV}`);
  }
}

export function readSecretsKeyEnv(source: Readonly<Record<string, string | undefined>>): SecretsKey | undefined {
  const value = source[SECRETS_KEY_ENV];
  if (value === undefined || value === '') return undefined;
  if (!BASE64_32_BYTES.test(value)) throw new SecretsKeyEnvError();
  return createSecretsKey(Buffer.from(value, 'base64'));
}

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretsKey } from './secret-box.ts';
import { readSecretsKeyEnv, SecretsKeyEnvError } from './secrets-key.ts';

describe('readSecretsKeyEnv', () => {
  it('[core:env-secrets-key] missing or empty is undefined: the boot goes on without the key', () => {
    expect(readSecretsKeyEnv({})).toBeUndefined();
    expect(readSecretsKeyEnv({ SECRETS_KEY: '' })).toBeUndefined();
  });

  it('[core:env-secrets-key] 32 bytes in base64 become the key, with the same fingerprint as whoever created it from the bytes', () => {
    const bytes = randomBytes(32);

    const key = readSecretsKeyEnv({ SECRETS_KEY: bytes.toString('base64') });

    expect(key?.fingerprint).toBe(createSecretsKey(bytes).fingerprint);
  });

  it('[core:env-secrets-key] invalid (short, long, outside base64, with a space, extra bits at the end) throws only with the name, never the value', () => {
    const valid = randomBytes(32).toString('base64');
    const invalid = [
      randomBytes(16).toString('base64'),
      randomBytes(48).toString('base64'),
      `${valid.slice(0, 42)}!=`,
      ` ${valid}`,
      randomBytes(32).toString('hex'),
      `${valid.slice(0, 42)}B=`,
    ];

    for (const value of invalid) {
      const failure = (() => {
        try {
          readSecretsKeyEnv({ SECRETS_KEY: value });
        } catch (error) {
          return error;
        }
        return undefined;
      })();
      expect(failure, value.length.toString()).toBeInstanceOf(SecretsKeyEnvError);
      expect(failure).toMatchObject({ name: 'SecretsKeyEnvError', message: 'invalid variable: SECRETS_KEY' });
      expect(JSON.stringify(failure) + String(failure)).not.toContain(value.trim().slice(0, 12));
    }
  });
});

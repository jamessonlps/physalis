import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createSecretsKey, SECRET_SCHEME, secretText, SecretsUnavailableError, type SealedSecret } from './secret-box.ts';

const binding = { workspaceId: randomUUID(), provider: 'anthropic' };
const secret = `key-${randomUUID()}`;

function revealed(result: ReturnType<ReturnType<typeof createSecretsKey>['open']>): string | null {
  return result.state === 'ok' ? result.secret.reveal() : null;
}

describe('AI key encryption', () => {
  it('[core:encrypted-secret] the round trip returns the secret, with a new nonce on each write and nothing of the plain text in what goes to the database', () => {
    const key = createSecretsKey(randomBytes(32));

    const first = key.seal(binding, secret);
    const second = key.seal(binding, secret);

    expect(revealed(key.open(binding, first))).toBe(secret);
    expect(revealed(key.open(binding, second))).toBe(secret);
    expect(first.nonce).toHaveLength(12);
    expect(first.tag).toHaveLength(16);
    expect(first.scheme).toBe(SECRET_SCHEME);
    expect(first.keyFingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(first.keyFingerprint).toBe(key.fingerprint);
    expect(first.nonce.equals(second.nonce)).toBe(false);
    expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
    expect(first.ciphertext.toString('utf8')).not.toContain(secret.slice(0, 12));
  });

  it('[core:encrypted-secret] the AAD of another workspace or of another provider does not decrypt: it becomes unreadable, without throwing', () => {
    const key = createSecretsKey(randomBytes(32));
    const sealed = key.seal(binding, secret);

    expect(key.open({ ...binding, workspaceId: randomUUID() }, sealed)).toEqual({ state: 'unreadable' });
    expect(key.open({ ...binding, provider: 'openai' }, sealed)).toEqual({ state: 'unreadable' });
  });

  it('[core:secret-purpose-in-aad] a secret sealed for the GitHub token does not open as an AI key, and the AI key (no purpose) is the ai-credential one', () => {
    const key = createSecretsKey(randomBytes(32));
    const github = { workspaceId: binding.workspaceId, provider: 'github', purpose: 'github-credential' } as const;
    const sealed = key.seal(github, secret);

    expect(revealed(key.open(github, sealed))).toBe(secret);
    expect(key.open({ ...github, purpose: 'ai-credential' }, sealed)).toEqual({ state: 'unreadable' });
    expect(key.open({ workspaceId: binding.workspaceId, provider: 'github' }, sealed)).toEqual({ state: 'unreadable' });
    expect(revealed(key.open({ ...binding, purpose: 'ai-credential' }, key.seal(binding, secret)))).toBe(secret);
  });

  it('[core:encrypted-secret] the tampered row (text, tag, short nonce, unknown scheme) is unreadable', () => {
    const key = createSecretsKey(randomBytes(32));
    const sealed = key.seal(binding, secret);
    const flipped = Buffer.from(sealed.ciphertext);
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    const variants: SealedSecret[] = [
      { ...sealed, ciphertext: flipped },
      { ...sealed, tag: Buffer.alloc(16) },
      { ...sealed, nonce: sealed.nonce.subarray(0, 8) },
      { ...sealed, tag: sealed.tag.subarray(0, 8) },
      { ...sealed, scheme: 2 },
    ];

    for (const variant of variants) expect(key.open(binding, variant)).toEqual({ state: 'unreadable' });
  });

  it('[core:secret-key-swapped] another secrets key (another fingerprint) returns unreadable without throwing, and the same key recreated decrypts', () => {
    const bytes = randomBytes(32);
    const sealed = createSecretsKey(bytes).seal(binding, secret);
    const other = createSecretsKey(randomBytes(32));

    expect(other.fingerprint).not.toBe(sealed.keyFingerprint);
    expect(other.open(binding, sealed)).toEqual({ state: 'unreadable' });
    expect(other.open(binding, { ...sealed, keyFingerprint: other.fingerprint })).toEqual({ state: 'unreadable' });
    expect(revealed(createSecretsKey(bytes).open(binding, sealed))).toBe(secret);
  });

  it('[core:encrypted-secret] the idempotency digest depends on the secrets key and does not contain the secret', () => {
    const bytes = randomBytes(32);
    const digest = createSecretsKey(bytes).digest(secret);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(createSecretsKey(bytes).digest(secret)).toBe(digest);
    expect(createSecretsKey(randomBytes(32)).digest(secret)).not.toBe(digest);
    expect(digest).not.toContain(secret);
  });

  it('[core:encrypted-secret] the decrypted secret and the secrets key do not show up in JSON, String or inspect; the key needs 32 bytes', () => {
    const bytes = randomBytes(32);
    const key = createSecretsKey(bytes);
    const opened = key.open(binding, key.seal(binding, secret));
    if (opened.state !== 'ok') throw new Error('should decrypt');
    const holder = { opened, key };

    for (const text of [JSON.stringify(holder), String(opened.secret), String(key), inspect(holder, { depth: null, showHidden: true })]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(bytes.toString('base64'));
      expect(text).not.toContain(bytes.toString('hex'));
    }
    expect(JSON.stringify(secretText('x'))).toBe('"[secret]"');
    expect(() => createSecretsKey(randomBytes(16))).toThrow(new RangeError('the secrets key must be 32 bytes'));
    expect(new SecretsUnavailableError()).toMatchObject({ name: 'SecretsUnavailableError', message: 'the secrets key is not configured' });
  });
});

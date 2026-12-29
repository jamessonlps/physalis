import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import type { RevealableSecret } from '@physalis/contracts';

export const SECRET_SCHEME = 1;

export const SECRETS_KEY_BYTES = 32;

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const FINGERPRINT_LABEL = 'physalis:secrets-key:v1';
const HIDDEN = '[secret]';
const HIDDEN_KEY = '[secrets key]';

export type SecretText = RevealableSecret;

export function secretText(value: string): SecretText {
  return Object.freeze({
    reveal: () => value,
    toJSON: () => HIDDEN,
    toString: () => HIDDEN,
    [inspect.custom]: () => HIDDEN,
  });
}

export type SecretPurpose = 'ai-credential' | 'github-credential';

export interface SecretBinding {
  readonly workspaceId: string;
  readonly provider: string;
  readonly purpose?: SecretPurpose;
}

export interface SealedSecret {
  readonly ciphertext: Buffer;
  readonly nonce: Buffer;
  readonly tag: Buffer;
  readonly keyFingerprint: string;
  readonly scheme: number;
}

export type OpenedSecret = { readonly state: 'ok'; readonly secret: SecretText } | { readonly state: 'unreadable' };

export interface SecretsKey {
  readonly fingerprint: string;
  seal(binding: SecretBinding, plaintext: string): SealedSecret;
  open(binding: SecretBinding, sealed: SealedSecret): OpenedSecret;
  digest(text: string): string;
  toJSON(): string;
  toString(): string;
}

function aad(binding: SecretBinding): Buffer {
  return Buffer.from(`physalis:${binding.purpose ?? 'ai-credential'}:v1:${binding.workspaceId}:${binding.provider}`, 'utf8');
}

export function createSecretsKey(bytes: Uint8Array): SecretsKey {
  if (bytes.length !== SECRETS_KEY_BYTES) throw new RangeError('the secrets key must be 32 bytes');
  const key = Buffer.from(bytes);
  const fingerprint = createHmac('sha256', key).update(FINGERPRINT_LABEL, 'utf8').digest().subarray(0, 16).toString('hex');
  return Object.freeze({
    fingerprint,
    seal: (binding: SecretBinding, plaintext: string): SealedSecret => {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad(binding));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return { ciphertext, nonce, tag: cipher.getAuthTag(), keyFingerprint: fingerprint, scheme: SECRET_SCHEME };
    },
    open: (binding: SecretBinding, sealed: SealedSecret): OpenedSecret => {
      if (sealed.scheme !== SECRET_SCHEME || sealed.keyFingerprint !== fingerprint) return { state: 'unreadable' };
      if (sealed.nonce.length !== NONCE_BYTES || sealed.tag.length !== TAG_BYTES) return { state: 'unreadable' };
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, sealed.nonce, { authTagLength: TAG_BYTES });
        decipher.setAAD(aad(binding));
        decipher.setAuthTag(sealed.tag);
        const plaintext = Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString('utf8');
        return { state: 'ok', secret: secretText(plaintext) };
      } catch {
        return { state: 'unreadable' };
      }
    },
    digest: (text: string): string => createHmac('sha256', key).update(text, 'utf8').digest('hex'),
    toJSON: () => HIDDEN_KEY,
    toString: () => HIDDEN_KEY,
    [inspect.custom]: () => HIDDEN_KEY,
  });
}

export class SecretsUnavailableError extends Error {
  override readonly name = 'SecretsUnavailableError';

  constructor() {
    super('the secrets key is not configured');
  }
}

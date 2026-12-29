import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MasterKey, openSealedSecret, PUBLIC_KEY_PREFIX, publicKeyFromMasterKey, SEALED_PREFIX, sealSecret } from './index.ts';

const AAD = 'backup_settings:s3_secret_access_key';
const master = MasterKey.fromBytes(randomBytes(32));

function secret(): string {
  return `secret-${randomBytes(18).toString('base64url')}-ç`;
}

describe('secret seal', () => {
  it('[backup:seal-round-trip] seals and opens the same text; each seal is different', () => {
    const plaintext = secret();
    const publicKey = publicKeyFromMasterKey(master);
    const sealed = sealSecret(publicKey, plaintext, AAD);
    expect(sealed.startsWith(SEALED_PREFIX)).toBe(true);
    expect(sealed).not.toContain(plaintext);
    expect(openSealedSecret(master, sealed, AAD)).toBe(plaintext);
    expect(sealSecret(publicKey, plaintext, AAD)).not.toBe(sealed);
    expect(openSealedSecret(master, sealSecret(publicKey, '', AAD), AAD)).toBe('');
  });

  it('[backup:seal-wrong-aad] the AAD of another field is refused', () => {
    const sealed = sealSecret(publicKeyFromMasterKey(master), secret(), AAD);
    expect(() => openSealedSecret(master, sealed, 'backup_settings:s3_access_key_id')).toThrow(expect.objectContaining({ code: 'tampered_file' }));
    expect(() => openSealedSecret(master, sealed, '')).toThrow(TypeError);
    expect(() => sealSecret(publicKeyFromMasterKey(master), secret(), '')).toThrow(TypeError);
  });

  it('[backup:seal-only-with-public-key] seals only with the public key; opening with another master key fails', () => {
    const publicKey = publicKeyFromMasterKey(master);
    expect(publicKey).toMatch(new RegExp(`^${PUBLIC_KEY_PREFIX}[A-Za-z0-9_-]{43}$`));
    expect(publicKeyFromMasterKey(MasterKey.fromBytes(randomBytes(32)))).not.toBe(publicKey);
    const plaintext = secret();
    const sealed = sealSecret(publicKey, plaintext, AAD);
    const other = MasterKey.fromBytes(randomBytes(32));
    expect(() => openSealedSecret(other, sealed, AAD)).toThrow(expect.objectContaining({ code: 'wrong_key' }));
    expect(openSealedSecret(master, sealed, AAD)).toBe(plaintext);
  });

  it('the public key is deterministic for the same master key', () => {
    const bytes = randomBytes(32);
    expect(publicKeyFromMasterKey(MasterKey.fromBytes(bytes))).toBe(publicKeyFromMasterKey(MasterKey.fromBytes(bytes)));
  });

  it('a tampered seal is refused', () => {
    const sealed = sealSecret(publicKeyFromMasterKey(master), secret(), AAD);
    const bytes = Buffer.from(sealed.slice(SEALED_PREFIX.length), 'base64url');
    for (const position of [10, 4 + 32 + 3, bytes.length - 20, bytes.length - 1]) {
      const changed = Buffer.from(bytes);
      changed[position] = (changed[position] ?? 0) ^ 0x01;
      const forged = `${SEALED_PREFIX}${changed.toString('base64url')}`;
      expect(() => openSealedSecret(master, forged, AAD)).toThrow(expect.objectContaining({ code: 'tampered_file' }));
    }
  });

  it('malformed seal and public key give an unknown format', () => {
    const publicKey = publicKeyFromMasterKey(master);
    for (const bad of ['', 'physalis-sealed-v2:abc', SEALED_PREFIX, `${SEALED_PREFIX}not+base64`, `${SEALED_PREFIX}${randomBytes(20).toString('base64url')}`]) {
      expect(() => openSealedSecret(master, bad, AAD), bad).toThrow(expect.objectContaining({ code: 'unknown_format' }));
    }
    for (const bad of ['', publicKey.slice(PUBLIC_KEY_PREFIX.length), `${PUBLIC_KEY_PREFIX}${randomBytes(31).toString('base64url')}`, `${PUBLIC_KEY_PREFIX}@@`]) {
      expect(() => sealSecret(bad, secret(), AAD), bad).toThrow(expect.objectContaining({ code: 'unknown_format' }));
    }
  });
});

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { BackupError } from './errors.ts';
import { deriveSubkeys } from './keys.ts';
import type { MasterKey } from './keys.ts';

export const PUBLIC_KEY_PREFIX = 'physalis-x25519-v1:';
export const SEALED_PREFIX = 'physalis-sealed-v1:';
const SEAL_LABEL = 'physalis/backup/secrets/seal/v1';
const RAW_KEY_BYTES = 32;
const RECIPIENT_ID_BYTES = 4;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const SEAL_HEADER_BYTES = RECIPIENT_ID_BYTES + RAW_KEY_BYTES;

const PKCS8_X25519_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function rawPublicKey(key: KeyObject): Buffer {
  return Buffer.from(key.export({ format: 'der', type: 'spki' }).subarray(SPKI_X25519_PREFIX.length));
}

function publicKeyFromRaw(raw: Buffer): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_X25519_PREFIX, raw]), format: 'der', type: 'spki' });
}

function secretsPrivateKey(masterKey: MasterKey): KeyObject {
  const seed = deriveSubkeys(masterKey).secretsSeed;
  return createPrivateKey({ key: Buffer.concat([PKCS8_X25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

function recipientId(rawPublic: Buffer): Buffer {
  return createHash('sha256').update(rawPublic).digest().subarray(0, RECIPIENT_ID_BYTES);
}

function sealKey(shared: Buffer, ephemeralPublic: Buffer, rawRecipient: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([ephemeralPublic, rawRecipient]), SEAL_LABEL, RAW_KEY_BYTES));
}

function decodePrefixed(value: string, prefix: string): Buffer {
  const body = value.startsWith(prefix) ? value.slice(prefix.length) : '';
  if (!BASE64URL.test(body)) throw new BackupError('unknown_format');
  return Buffer.from(body, 'base64url');
}

function requireAad(aad: string): Buffer {
  if (aad === '') throw new TypeError('the seal AAD is required');
  return Buffer.from(aad, 'utf8');
}

export function publicKeyFromMasterKey(masterKey: MasterKey): string {
  const raw = rawPublicKey(createPublicKey(secretsPrivateKey(masterKey)));
  return `${PUBLIC_KEY_PREFIX}${raw.toString('base64url')}`;
}

export function sealSecret(publicKey: string, plaintext: string, aad: string): string {
  const aadBytes = requireAad(aad);
  const rawRecipient = decodePrefixed(publicKey, PUBLIC_KEY_PREFIX);
  if (rawRecipient.length !== RAW_KEY_BYTES) throw new BackupError('unknown_format');
  const ephemeral = generateKeyPairSync('x25519');
  const ephemeralPublic = rawPublicKey(ephemeral.publicKey);
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: publicKeyFromRaw(rawRecipient) });
  const header = Buffer.concat([recipientId(rawRecipient), ephemeralPublic]);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', sealKey(shared, ephemeralPublic, rawRecipient), nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.concat([header, aadBytes]));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${SEALED_PREFIX}${Buffer.concat([header, nonce, ciphertext, cipher.getAuthTag()]).toString('base64url')}`;
}

export function openSealedSecret(masterKey: MasterKey, sealed: string, aad: string): string {
  const aadBytes = requireAad(aad);
  const bytes = decodePrefixed(sealed, SEALED_PREFIX);
  if (bytes.length < SEAL_HEADER_BYTES + NONCE_BYTES + TAG_BYTES) throw new BackupError('unknown_format');
  const privateKey = secretsPrivateKey(masterKey);
  const rawRecipient = rawPublicKey(createPublicKey(privateKey));
  const header = bytes.subarray(0, SEAL_HEADER_BYTES);
  if (!header.subarray(0, RECIPIENT_ID_BYTES).equals(recipientId(rawRecipient))) throw new BackupError('wrong_key');
  const ephemeralPublic = header.subarray(RECIPIENT_ID_BYTES);
  const nonce = bytes.subarray(SEAL_HEADER_BYTES, SEAL_HEADER_BYTES + NONCE_BYTES);
  const tag = bytes.subarray(bytes.length - TAG_BYTES);
  const ciphertext = bytes.subarray(SEAL_HEADER_BYTES + NONCE_BYTES, bytes.length - TAG_BYTES);
  try {
    const shared = diffieHellman({ privateKey, publicKey: publicKeyFromRaw(ephemeralPublic) });
    const decipher = createDecipheriv('aes-256-gcm', sealKey(shared, ephemeralPublic, rawRecipient), nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.concat([header, aadBytes]));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new BackupError('tampered_file');
  }
}

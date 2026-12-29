import { hkdfSync } from 'node:crypto';
import { inspect } from 'node:util';

export const MASTER_KEY_BYTES = 32;

export const KEY_LABELS = {
  file: 'physalis/backup/file/v1',
  secrets: 'physalis/backup/secrets/v1',
  keyId: 'physalis/backup/key-id/v1',
} as const;

const KEY_ID_BYTES = 4;

export class MasterKey {
  readonly #bytes: Buffer;

  private constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  static fromBytes(bytes: Uint8Array): MasterKey {
    if (bytes.length !== MASTER_KEY_BYTES) throw new RangeError(`the master key has ${String(MASTER_KEY_BYTES)} bytes`);
    return new MasterKey(Buffer.from(bytes));
  }

  derive(label: string, length: number): Buffer {
    return hkdf(this.#bytes, label, length);
  }

  toString(): string {
    return 'MasterKey [hidden]';
  }

  toJSON(): string {
    return this.toString();
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

function hkdf(ikm: Buffer, info: string, length: number): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), info, length));
}

export interface Subkeys {
  fileKey: Buffer;
  secretsSeed: Buffer;
  keyId: string;
}

export function deriveSubkeys(masterKey: MasterKey): Subkeys {
  const fileKey = masterKey.derive(KEY_LABELS.file, MASTER_KEY_BYTES);
  return {
    fileKey,
    secretsSeed: masterKey.derive(KEY_LABELS.secrets, MASTER_KEY_BYTES),
    keyId: hkdf(fileKey, KEY_LABELS.keyId, KEY_ID_BYTES).toString('hex'),
  };
}

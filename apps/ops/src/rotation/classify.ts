import { BackupError, isObjectCopyName, parseBackupFileName, type PlaintextDigest } from '@physalis/backup';
import type { BackupErrorCode } from '@physalis/contracts';
import type { RestoreDrillOutcome } from '../restore-drill/command.ts';

export type RotationTarget =
  | { readonly kind: 'object'; readonly name: string }
  | { readonly kind: 'pair'; readonly fileName: string; readonly manifestName: string };

export interface RotationPlan {
  readonly targets: readonly RotationTarget[];
  readonly ignored: number;
}

export function planRotation(names: readonly string[]): RotationPlan {
  const present = new Set(names);
  const objects = names.filter(isObjectCopyName).sort();
  const pairs = names
    .flatMap((name) => {
      const parsed = parseBackupFileName(name);
      return parsed !== undefined && present.has(parsed.manifestName) ? [parsed] : [];
    })
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.fileName < b.fileName ? 1 : -1));
  const targets: RotationTarget[] = [
    ...objects.map((name) => ({ kind: 'object' as const, name })),
    ...pairs.map((parsed) => ({ kind: 'pair' as const, fileName: parsed.fileName, manifestName: parsed.manifestName })),
  ];
  return { targets, ignored: names.length - objects.length - 2 * pairs.length };
}

export interface RotationKeys {
  readonly oldKeyId: string;
  readonly newKeyId: string;
}

export type HeaderRead = { readonly ok: true; readonly keyId: string } | { readonly ok: false; readonly errorCode: BackupErrorCode };

export type ItemAction =
  | { readonly action: 'rekey' }
  | { readonly action: 'done' }
  | { readonly action: 'finish_manifest' }
  | { readonly action: 'blocked'; readonly errorCode: BackupErrorCode };

const REKEY: ItemAction = { action: 'rekey' };
const DONE: ItemAction = { action: 'done' };
const blocked = (errorCode: BackupErrorCode): ItemAction => ({ action: 'blocked', errorCode });

export function classifyObjectCopy(header: HeaderRead, keys: RotationKeys): ItemAction {
  if (!header.ok) return blocked(header.errorCode);
  if (header.keyId === keys.newKeyId) return DONE;
  if (header.keyId === keys.oldKeyId) return REKEY;
  return blocked('wrong_key');
}

export type ManifestRead = { readonly ok: true; readonly keyId: string; readonly sha256: string } | { readonly ok: false };

export function classifyPair(input: { readonly header: HeaderRead; readonly manifest: ManifestRead; readonly fileSha256: string }, keys: RotationKeys): ItemAction {
  const { header, manifest } = input;
  if (!header.ok) return blocked(header.errorCode);
  if (!manifest.ok) return blocked('invalid_manifest');
  const known = [keys.oldKeyId, keys.newKeyId];
  if (!known.includes(header.keyId) || !known.includes(manifest.keyId)) return blocked('wrong_key');
  const sameSha = manifest.sha256 === input.fileSha256;
  const fileIsNew = header.keyId === keys.newKeyId;
  const manifestIsNew = manifest.keyId === keys.newKeyId;
  if (fileIsNew === manifestIsNew) {
    if (!sameSha) return blocked('checksum_mismatch');
    return fileIsNew ? DONE : REKEY;
  }
  if (fileIsNew && !sameSha) return { action: 'finish_manifest' };
  return blocked('invalid_manifest');
}

const ITEM_PROBLEMS: ReadonlySet<BackupErrorCode> = new Set(['wrong_key', 'tampered_file', 'checksum_mismatch', 'unknown_format', 'unsupported_version', 'invalid_manifest']);

export function isItemProblem(error: unknown): error is BackupError {
  return error instanceof BackupError && ITEM_PROBLEMS.has(error.code);
}

export function assertSamePlaintext(expected: PlaintextDigest, actual: PlaintextDigest): void {
  if (expected.sha256 !== actual.sha256 || expected.sizeBytes !== actual.sizeBytes) throw new BackupError('checksum_mismatch');
}

export function drillFailureCode(outcome: Exclude<RestoreDrillOutcome, { readonly status: 'ok' }>): BackupErrorCode {
  return outcome.status === 'busy' ? 'busy' : outcome.errorCode;
}

export interface RotationCounts {
  pairsRekeyed: number;
  pairsAlready: number;
  objectsRekeyed: number;
  objectsAlready: number;
}

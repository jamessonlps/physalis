import type { BackupErrorCode } from '@physalis/contracts';
import { EXIT_BUSY } from '../backup-now/command.ts';
import type { RestoreDrillOutcome } from '../restore-drill/command.ts';

export const USAGE = 'Usage: pnpm run ops:rotate-key (no arguments; the old key comes from BACKUP_MASTER_KEY_FILE and the new one from BACKUP_NEW_MASTER_KEY_FILE)\n';

export type RotationSecretState = 'resealed' | 'already' | 'none' | 'unreadable';

export interface BlockedItem {
  readonly name: string;
  readonly errorCode: BackupErrorCode;
}

export type RotationStage = 'preflight' | 'rekey' | 'commit' | 'verification';

export type RotateKeyOutcome =
  | {
      readonly status: 'ok';
      readonly keyId: string;
      readonly pairsRekeyed: number;
      readonly pairsAlready: number;
      readonly objectsRekeyed: number;
      readonly objectsAlready: number;
      readonly ignored: number;
      readonly secret: RotationSecretState;
      readonly drill: Extract<RestoreDrillOutcome, { readonly status: 'ok' }>;
    }
  | { readonly status: 'busy' }
  | { readonly status: 'failed'; readonly stage: RotationStage; readonly errorCode: BackupErrorCode; readonly blocked: readonly BlockedItem[] };

export const MAX_BLOCKED_LISTED = 20;

export function rotateKeyUsageError(argv: readonly string[]): string | null {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  return args.length === 0 ? null : USAGE;
}

const count = new Intl.NumberFormat('en-US');

function plural(value: number, one: string, many: string): string {
  return `${count.format(value)} ${value === 1 ? one : many}`;
}

function secretText(secret: RotationSecretState): string {
  if (secret === 'none') return 'S3 secret: none stored.';
  if (secret === 'unreadable') return 'Warning: the stored S3 secret does not open with either key: save the destination again when you return to S3.';
  return 'S3 secret: sealed with the new key.';
}

function okText(outcome: Extract<RotateKeyOutcome, { readonly status: 'ok' }>): string {
  const lines = [
    [
      `Rotation complete: the new key (id ${outcome.keyId}) opens all the backups and attachments in the destination.`,
      `Pairs: ${plural(outcome.pairsRekeyed, 're-encrypted', 're-encrypted')}, ${plural(outcome.pairsAlready, 'already up to date', 'already up to date')}.`,
      `Attachments: ${plural(outcome.objectsRekeyed, 're-encrypted', 're-encrypted')}, ${plural(outcome.objectsAlready, 'already up to date', 'already up to date')}.`,
      secretText(outcome.secret),
      'Restore drill with the new key: ok.',
    ].join(' '),
  ];
  if (outcome.ignored === 1) lines.push('Ignored: 1 file in the destination that is neither a full backup nor an attachment copy (not touched).');
  if (outcome.ignored > 1) lines.push(`Ignored: ${count.format(outcome.ignored)} files in the destination that are neither a full backup nor an attachment copy (not touched).`);
  lines.push('Store the new key in your password manager now, and discard the old one only after a successful restore drill.');
  return `${lines.join('\n')}\n`;
}

function blockedLines(blocked: readonly BlockedItem[]): string[] {
  const listed = blocked.slice(0, MAX_BLOCKED_LISTED).map((item) => `- ${item.name} (${item.errorCode})`);
  const rest = blocked.length - listed.length;
  return rest > 0 ? [...listed, `and ${count.format(rest)} more.`] : listed;
}

const BLOCKED_DECISION =
  'Each item in the list is bad and the decision is yours: restore its copy from another place, or remove it by hand from the destination and run the command again (a removed attachment copy comes back in the next backup if the object still exists in the bucket).';

function failureText(outcome: Extract<RotateKeyOutcome, { readonly status: 'failed' }>): string {
  const { stage, errorCode, blocked } = outcome;
  if (stage === 'preflight') return `The rotation did not start (${errorCode}): nothing was re-encrypted and the new key was not published.\n`;
  const interrupted = blocked[0]?.errorCode !== errorCode;
  if (stage === 'rekey' && !interrupted) {
    return [
      `The rotation stopped: ${plural(blocked.length, 'item in the destination does not open', 'items in the destination do not open')} with either the old key or the new one. Nothing was deleted and the new key was not published yet.`,
      ...blockedLines(blocked),
      BLOCKED_DECISION,
      '',
    ].join('\n');
  }
  if (stage === 'rekey' && blocked.length > 0) {
    return [
      `The rotation stopped midway (${errorCode}). Nothing was deleted and the new key was not published yet. Up to the stop, ${plural(blocked.length, 'item in the destination did not open', 'items in the destination did not open')} with either the old key or the new one:`,
      ...blockedLines(blocked),
      `The others open with the old key or with the new one. ${BLOCKED_DECISION}`,
      '',
    ].join('\n');
  }
  if (stage === 'rekey') {
    return `The rotation stopped midway (${errorCode}). Nothing was deleted and the new key was not published yet: each file opens with the old key or with the new one. Repeat the command with the same two keys to continue.\n`;
  }
  if (stage === 'commit') return `The destination was re-encrypted, but the new key was not published (${errorCode}). Nothing was deleted; repeat the command with the same two keys.\n`;
  return `The restore drill with the new key failed (${errorCode}), and the new key is already published: keep the old one. Check the destination and repeat the command with the same two keys: the pass finds everything ready, the seal stays as it is, and the restore drill runs again with the new key.\n`;
}

export interface RotateKeyPorts {
  runRotateKey(): Promise<RotateKeyOutcome>;
  print(text: string): void;
  printError(text: string): void;
}

export async function runRotateKeyNow(ports: RotateKeyPorts): Promise<number> {
  const outcome = await ports.runRotateKey();
  if (outcome.status === 'busy') {
    ports.printError('Another backup is in progress: nothing was done.\n');
    return EXIT_BUSY;
  }
  if (outcome.status === 'failed') {
    ports.printError(failureText(outcome));
    return 1;
  }
  ports.print(okText(outcome));
  return 0;
}

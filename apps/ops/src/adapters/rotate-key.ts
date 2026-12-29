import {
  BackupError,
  openSealedSecret,
  parseBackupManifest,
  parseBackupManifestJson,
  plaintextDigest,
  publicKeyFromMasterKey,
  readBackupFileHeader,
  rekeyFile,
  sealSecret,
  serializeBackupManifest,
  type BackupDestination,
  type MasterKey,
} from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD, type BackupErrorCode, type BackupManifest } from '@physalis/contracts';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BlockedItem, RotateKeyOutcome, RotationSecretState, RotationStage } from '../rotate-key/command.ts';
import {
  assertSamePlaintext,
  classifyObjectCopy,
  classifyPair,
  drillFailureCode,
  isItemProblem,
  planRotation,
  type RotationCounts,
  type RotationKeys,
} from '../rotation/classify.ts';
import { settle } from '../settle.ts';
import { keyIdOf, type OpsContext } from './context.ts';
import { runRestoreDrill } from './restore-drill.ts';
import { OPS_SPAN } from './run-backup.ts';
import { ensureWorkDir, RUN_DIR_PREFIX } from './work-dir.ts';

const MAX_COMMIT_ATTEMPTS = 3;

type SealState =
  | { readonly kind: 'none' }
  | { readonly kind: 'reseal'; readonly secret: string }
  | { readonly kind: 'already' }
  | { readonly kind: 'unreadable' };

function tryOpen(masterKey: MasterKey, sealed: string): string | null {
  try {
    return openSealedSecret(masterKey, sealed, BACKUP_S3_SECRET_AAD);
  } catch {
    return null;
  }
}

function sealStateOf(oldKey: MasterKey, newKey: MasterKey, sealed: string | null): SealState {
  if (sealed === null) return { kind: 'none' };
  const secret = tryOpen(oldKey, sealed);
  if (secret !== null) return { kind: 'reseal', secret };
  return tryOpen(newKey, sealed) === null ? { kind: 'unreadable' } : { kind: 'already' };
}

interface PassResult {
  readonly counts: RotationCounts;
  readonly ignored: number;
  readonly blocked: readonly BlockedItem[];
}

interface PassInput {
  readonly destination: BackupDestination;
  readonly oldKey: MasterKey;
  readonly newKey: MasterKey;
  readonly keys: RotationKeys;
  readonly runDir: string;
  readonly signal: AbortSignal;
  readonly blocked: BlockedItem[];
}

async function rekeyChecked(input: PassInput, local: string) {
  const output = `${local}.new`;
  const rekeyed = await rekeyFile(input.oldKey, input.newKey, local, output);
  assertSamePlaintext(rekeyed.plaintext, await plaintextDigest(input.newKey, output));
  return { output, encrypted: rekeyed.encrypted };
}

async function rotateObject(input: PassInput, name: string, dir: string): Promise<'rekeyed' | 'already'> {
  const local = join(dir, name);
  await input.destination.get(name, local);
  const action = classifyObjectCopy({ ok: true, keyId: (await readBackupFileHeader(local)).keyId }, input.keys);
  if (action.action === 'blocked') throw new BackupError(action.errorCode);
  if (action.action !== 'rekey') return 'already';
  const { output } = await rekeyChecked(input, local);
  await input.destination.put(name, output);
  return 'rekeyed';
}

async function putManifest(input: PassInput, manifestName: string, manifest: BackupManifest, file: { sizeBytes: number; sha256: string }, dir: string): Promise<void> {
  const next = parseBackupManifest({ ...manifest, sizeBytes: file.sizeBytes, sha256: file.sha256, keyId: input.keys.newKeyId });
  const path = join(dir, `${manifestName}.new`);
  await writeFile(path, serializeBackupManifest(next), { mode: 0o600 });
  await input.destination.put(manifestName, path);
}

async function rotatePair(input: PassInput, target: { readonly fileName: string; readonly manifestName: string }, dir: string): Promise<'rekeyed' | 'already'> {
  const filePath = join(dir, target.fileName);
  const manifestPath = join(dir, target.manifestName);
  const fetched = await input.destination.get(target.fileName, filePath);
  await input.destination.get(target.manifestName, manifestPath);
  const manifest = parseBackupManifestJson(await readFile(manifestPath, 'utf8'));
  const header = await readBackupFileHeader(filePath);
  const action = classifyPair(
    { header: { ok: true, keyId: header.keyId }, manifest: { ok: true, keyId: manifest.keyId, sha256: manifest.sha256 }, fileSha256: fetched.sha256 },
    input.keys,
  );
  if (action.action === 'blocked') throw new BackupError(action.errorCode);
  if (action.action === 'done') return 'already';
  if (action.action === 'finish_manifest') {
    await plaintextDigest(input.newKey, filePath);
    await putManifest(input, target.manifestName, manifest, fetched, dir);
    return 'rekeyed';
  }
  const { output, encrypted } = await rekeyChecked(input, filePath);
  await input.destination.put(target.fileName, output);
  await putManifest(input, target.manifestName, manifest, encrypted, dir);
  return 'rekeyed';
}

async function rekeyDestination(input: PassInput): Promise<PassResult> {
  const plan = planRotation((await input.destination.list()).map((object) => object.name));
  const counts: RotationCounts = { pairsRekeyed: 0, pairsAlready: 0, objectsRekeyed: 0, objectsAlready: 0 };
  const { blocked } = input;
  for (const [index, target] of plan.targets.entries()) {
    input.signal.throwIfAborted();
    const dir = join(input.runDir, String(index));
    await mkdir(dir);
    try {
      if (target.kind === 'object') {
        if ((await rotateObject(input, target.name, dir)) === 'rekeyed') counts.objectsRekeyed += 1;
        else counts.objectsAlready += 1;
      } else if ((await rotatePair(input, target, dir)) === 'rekeyed') counts.pairsRekeyed += 1;
      else counts.pairsAlready += 1;
    } catch (error) {
      if (!isItemProblem(error)) throw error;
      blocked.push({ name: target.kind === 'object' ? target.name : target.fileName, errorCode: error.code });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return { counts, ignored: plan.ignored, blocked };
}

async function commitRotation(ctx: OpsContext, newKey: MasterKey, expected: string | null): Promise<RotationSecretState> {
  const publicKey = publicKeyFromMasterKey(newKey);
  const keyId = keyIdOf(newKey);
  let current = expected;
  for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt += 1) {
    const seal = sealStateOf(ctx.masterKey, newKey, current);
    const sealedSecret = seal.kind === 'reseal' ? sealSecret(publicKey, seal.secret, BACKUP_S3_SECRET_AAD) : null;
    if (await ctx.ops.commitKeyRotation({ expectedSealedSecret: current, sealedSecret, publicKey, keyId }, ctx.clock.now())) {
      return seal.kind === 'reseal' ? 'resealed' : seal.kind;
    }
    current = (await ctx.ops.readKeyStateForOps()).sealedSecret;
  }
  throw new BackupError('internal');
}

interface Committed {
  readonly keyId: string;
  readonly pass: PassResult;
  readonly secret: RotationSecretState;
}

type Failed = Extract<RotateKeyOutcome, { readonly status: 'failed' }>;
type LockedResult = { readonly committed: true; readonly value: Committed } | { readonly committed: false; readonly failure: Failed };

function failed(stage: RotationStage, errorCode: BackupErrorCode, blocked: readonly BlockedItem[] = []): LockedResult {
  return { committed: false, failure: { status: 'failed', stage, errorCode, blocked } };
}

async function rotateUnderLock(ctx: OpsContext, newKey: MasterKey, signal: AbortSignal): Promise<LockedResult> {
  const keys = { oldKeyId: keyIdOf(ctx.masterKey), newKeyId: keyIdOf(newKey) };
  const pre = await settle(async () => {
    const settings = await ctx.ops.readBackupDestinationForOps();
    const { sealedSecret } = await ctx.ops.readKeyStateForOps();
    if (settings.kind === 's3' && sealStateOf(ctx.masterKey, newKey, sealedSecret).kind === 'unreadable') throw new BackupError('wrong_key');
    return { settings, sealedSecret };
  });
  if (!pre.ok) return failed('preflight', pre.errorCode);

  const blockedSoFar: BlockedItem[] = [];
  const pass = await settle(async () => {
    await ensureWorkDir(ctx.workDir);
    const runDir = await mkdtemp(join(ctx.workDir, RUN_DIR_PREFIX));
    try {
      const destination = ctx.openDestination(pre.value.settings);
      return await rekeyDestination({ destination, oldKey: ctx.masterKey, newKey, keys, runDir, signal, blocked: blockedSoFar });
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });
  if (!pass.ok) return failed('rekey', pass.errorCode, blockedSoFar);
  const { counts, blocked } = pass.value;
  ctx.log.info(
    {
      rotation_pairs_rekeyed: counts.pairsRekeyed,
      rotation_pairs_already: counts.pairsAlready,
      rotation_objects_rekeyed: counts.objectsRekeyed,
      rotation_objects_already: counts.objectsAlready,
      rotation_ignored: pass.value.ignored,
      rotation_blocked: blocked.length,
    },
    'key rotation pass finished',
  );
  const [first] = blocked;
  if (first !== undefined) return failed('rekey', first.errorCode, blocked);

  const commit = await settle(() => commitRotation(ctx, newKey, pre.value.sealedSecret));
  if (!commit.ok) return failed('commit', commit.errorCode);
  return { committed: true, value: { keyId: keys.newKeyId, pass: pass.value, secret: commit.value } };
}

async function verify(ctx: OpsContext, newKey: MasterKey, committed: Committed, signal: AbortSignal): Promise<RotateKeyOutcome> {
  const drill = await runRestoreDrill({ ...ctx, masterKey: newKey }, { trigger: 'manual', signal });
  if (drill.status !== 'ok') return { status: 'failed', stage: 'verification', errorCode: drillFailureCode(drill), blocked: [] };
  return { status: 'ok', keyId: committed.keyId, ...committed.pass.counts, ignored: committed.pass.ignored, secret: committed.secret, drill };
}

function logOutcome(ctx: OpsContext, outcome: RotateKeyOutcome): void {
  const fields = { [ATTRIBUTES.backupStatus]: outcome.status };
  if (outcome.status === 'failed') ctx.log.error({ ...fields, [ATTRIBUTES.backupErrorCode]: outcome.errorCode, rotation_blocked: outcome.blocked.length }, 'key rotation failed');
  else if (outcome.status === 'ok') ctx.log.info(fields, 'key rotation complete');
  else ctx.log.warn(fields, 'key rotation did not run: another process holds the backup lock');
}

export async function runRotateKey(ctx: OpsContext, input: { readonly newMasterKey: MasterKey; readonly signal: AbortSignal }): Promise<RotateKeyOutcome> {
  const { newMasterKey, signal } = input;
  return withSpan(SPAN_NAMES.backupRotateKey, OPS_SPAN, async (span) => {
    const locked = await ctx.ops.withBackupLock(() => rotateUnderLock(ctx, newMasterKey, signal));
    let outcome: RotateKeyOutcome;
    if (locked.status === 'busy') outcome = { status: 'busy' };
    else if (locked.value.committed) outcome = await verify(ctx, newMasterKey, locked.value.value, signal);
    else outcome = locked.value.failure;
    span.setAttribute(ATTRIBUTES.backupStatus, outcome.status);
    if (outcome.status === 'failed') span.setAttribute(ATTRIBUTES.backupErrorCode, outcome.errorCode);
    logOutcome(ctx, outcome);
    return outcome;
  });
}

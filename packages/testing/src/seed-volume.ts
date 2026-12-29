import { TASK_REF_PREFIX } from '@physalis/contracts';
import { CREATE_TASK_OPERATION, DEFAULT_STATUSES, positionAfter, searchVector, UPDATE_TASK_OPERATION } from '@physalis/core/testing';
import { activity, actors, items, lists, refCounters, spaces, statuses, tasks, type Database, type DbConnection } from '@physalis/db';
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { buildPdf, buildZip, docxDocumentXml, docxParagraph } from './extract-fixtures.ts';

export const DEFAULT_VOLUME = { seed: 20_261_119, lists: 200, tasks: 20_000, activities: 100_000 } as const;

export const DESCRIPTION_BANDS = [
  { min: 2, max: 500, fraction: 0.9 },
  { min: 501, max: 10_000, fraction: 0.08 },
  { min: 10_001, max: 50_000, fraction: 0.02 },
] as const;

export const VOLUME_TERMS = { rare: 'zirconita', common: 'report', long: 'homologation' } as const;

export const VOLUME_PREFIX = 'Volume';
export const VOLUME_SPACE = 'Measurement volume';

export interface VolumeOptions {
  readonly seed?: number;
  readonly lists?: number;
  readonly tasks?: number;
  readonly activities?: number;
}

export interface PlannedVolumeList {
  readonly index: number;
  readonly name: string;
}

export interface PlannedVolumeTask {
  readonly index: number;
  readonly listIndex: number;
  readonly title: string;
  readonly descriptionLength: number;
  readonly activities: number;
}

export interface VolumePlan {
  readonly seed: number;
  readonly lists: readonly PlannedVolumeList[];
  readonly tasks: readonly PlannedVolumeTask[];
  readonly activities: number;
}

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const VOCABULARY = [
  'report', 'client', 'delivery', 'review', 'meeting', 'proposal', 'contract', 'budget', 'deadline', 'team',
  'order', 'inventory', 'campaign', 'research', 'content', 'supplier', 'agenda', 'spreadsheet', 'version', 'adjustment',
  'report', 'measurement', 'panel', 'registration', 'script', 'essay', 'prototype', 'translation', 'payment', 'note',
  'report', 'manual', 'training', 'audit', 'inventory', 'module', 'decision', 'agreement', 'meta', 'indicator',
] as const;

function pickWord(random: () => number): string {
  return VOCABULARY[Math.floor(random() * VOCABULARY.length)] ?? 'task';
}

function integerBetween(random: () => number, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

export function planVolume(options: VolumeOptions = {}): VolumePlan {
  const seed = options.seed ?? DEFAULT_VOLUME.seed;
  const listCount = options.lists ?? DEFAULT_VOLUME.lists;
  const taskCount = options.tasks ?? DEFAULT_VOLUME.tasks;
  const activityCount = options.activities ?? DEFAULT_VOLUME.activities;
  if (!Number.isInteger(listCount) || listCount < 1) throw new Error('the volume needs at least one list');
  if (!Number.isInteger(taskCount) || taskCount < 2) throw new Error('the volume needs at least two tasks');
  if (!Number.isInteger(activityCount) || activityCount < taskCount) throw new Error('the volume needs at least one activity per task');

  const random = generator(seed);
  const [first, second, third] = DESCRIPTION_BANDS;
  const longest = Math.round(taskCount * third.fraction);
  const middle = Math.round(taskCount * second.fraction);
  const bands: number[] = [...Array.from({ length: taskCount - longest - middle }, () => 0), ...Array.from({ length: middle }, () => 1), ...Array.from({ length: longest }, () => 2)];
  const fixedLongest = longest > 0 ? bands.length - 1 : 0;
  const rest = bands.filter((_band, index) => index !== 0 && index !== fixedLongest);
  for (let index = rest.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const kept = rest[index] ?? 0;
    rest[index] = rest[other] ?? 0;
    rest[other] = kept;
  }
  const ordered = [0, ...(longest > 0 ? [2] : []), ...rest];

  const extra = activityCount - taskCount;
  const perTask = Math.floor(extra / taskCount);
  const remainder = extra % taskCount;
  const lists = Array.from({ length: listCount }, (_unused, index): PlannedVolumeList => ({ index, name: `${VOLUME_PREFIX} ${String(index + 1).padStart(3, '0')}` }));
  const plannedTasks = ordered.map((band, index): PlannedVolumeTask => {
    const range = band === 2 ? third : band === 1 ? second : first;
    const descriptionLength = index === 0 ? first.min : index === 1 && band === 2 ? third.max : integerBetween(random, range.min, range.max);
    const words = [pickWord(random), pickWord(random), pickWord(random)];
    if (index % 1000 === 7) words.push(VOLUME_TERMS.rare);
    return {
      index,
      listIndex: index % listCount,
      title: `${VOLUME_PREFIX} ${String(index + 1).padStart(5, '0')} · ${words.join(' ')}`,
      descriptionLength,
      activities: 1 + perTask + (index < remainder ? 1 : 0),
    };
  });
  return { seed, lists, tasks: plannedTasks, activities: activityCount };
}

export function volumeDescription(plan: VolumePlan, task: PlannedVolumeTask): string {
  const random = generator(plan.seed + task.index * 7919);
  const tail = task.descriptionLength > DESCRIPTION_BANDS[0].max ? ` ${VOLUME_TERMS.long}` : '';
  const target = task.descriptionLength - tail.length;
  const parts: string[] = [];
  let size = 0;
  while (size - 1 < target) {
    const next = pickWord(random);
    parts.push(next);
    size += next.length + 1;
  }
  return `${parts.join(' ').slice(0, target)}${tail}`;
}

export interface VolumeArgs {
  readonly workspaceId: string;
  readonly options: VolumeOptions;
  readonly filesDir?: string;
}

export function parseVolumeArgs(argv: readonly string[]): VolumeArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      workspace: { type: 'string' },
      tasks: { type: 'string' },
      lists: { type: 'string' },
      activities: { type: 'string' },
      seed: { type: 'string' },
      'files-dir': { type: 'string' },
    },
  });
  const workspaceId = values.workspace;
  if (workspaceId === undefined || workspaceId === '') throw new Error('missing --workspace <id>');
  const options: VolumeOptions = {
    ...(values.tasks === undefined ? {} : { tasks: Number(values.tasks) }),
    ...(values.lists === undefined ? {} : { lists: Number(values.lists) }),
    ...(values.activities === undefined ? {} : { activities: Number(values.activities) }),
    ...(values.seed === undefined ? {} : { seed: Number(values.seed) }),
  };
  return { workspaceId, options, ...(values['files-dir'] === undefined ? {} : { filesDir: values['files-dir'] }) };
}

export interface SeedVolumeOptions extends VolumeOptions {
  readonly workspaceId: string;
  readonly batchSize?: number;
}

export interface SeedVolumeResult {
  readonly workspaceId: string;
  readonly spaceId: string;
  readonly listIds: readonly string[];
  readonly tasksCreated: number;
  readonly tasksExisting: number;
  readonly activityCreated: number;
}

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const PRIORITIES = ['normal', 'high', 'urgent'] as const;

function priorityAt(step: number): (typeof PRIORITIES)[number] | null {
  return step === 0 ? null : (PRIORITIES[(step - 1) % PRIORITIES.length] ?? 'normal');
}

async function userActorOf(connection: DbConnection, workspaceId: string): Promise<string> {
  const rows = await connection.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.kind, 'user')))
    .orderBy(actors.createdAt, actors.id)
    .limit(1);
  const actor = rows[0];
  if (actor === undefined) throw new Error('the workspace has no person actor');
  return actor.id;
}

async function ensureSpace(tx: Transaction, workspaceId: string): Promise<string> {
  const existing = await tx
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.name, VOLUME_SPACE), isNull(spaces.archivedAt)))
    .limit(1);
  if (existing[0] !== undefined) return existing[0].id;
  const positions = await tx.select({ position: spaces.position }).from(spaces).where(eq(spaces.workspaceId, workspaceId));
  const last = positions.map((row) => row.position).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).pop() ?? null;
  const [created] = await tx.insert(spaces).values({ workspaceId, name: VOLUME_SPACE, position: positionAfter(last) }).returning({ id: spaces.id });
  if (created === undefined) throw new Error('the space INSERT did not return the row');
  return created.id;
}

interface VolumeList {
  readonly id: string;
  readonly statusId: string;
}

async function ensureLists(tx: Transaction, workspaceId: string, spaceId: string, plan: VolumePlan): Promise<VolumeList[]> {
  const existing = await tx.select({ id: lists.id, name: lists.name }).from(lists).where(and(eq(lists.workspaceId, workspaceId), eq(lists.spaceId, spaceId)));
  const byName = new Map(existing.map((row) => [row.name, row.id]));
  const missing = plan.lists.filter((list) => !byName.has(list.name));
  if (missing.length > 0) {
    let position: string | null = null;
    const rows = plan.lists.map((list) => {
      position = positionAfter(position);
      return { workspaceId, spaceId, name: list.name, position };
    });
    const created = await tx
      .insert(lists)
      .values(rows.filter((row) => !byName.has(row.name)))
      .returning({ id: lists.id, name: lists.name });
    for (const row of created) byName.set(row.name, row.id);
    await tx.insert(statuses).values(created.flatMap((list) => DEFAULT_STATUSES.map((status) => ({ workspaceId, listId: list.id, isDefault: true, ...status }))));
  }
  const listIds = plan.lists.map((list) => {
    const id = byName.get(list.name);
    if (id === undefined) throw new Error(`the list ${list.name} was not stored`);
    return id;
  });
  const initial = await tx
    .select({ id: statuses.id, listId: statuses.listId })
    .from(statuses)
    .where(and(eq(statuses.workspaceId, workspaceId), inArray(statuses.listId, listIds), eq(statuses.group, 'not_started'), eq(statuses.isDefault, true)));
  const statusOf = new Map(initial.map((row) => [row.listId, row.id]));
  return listIds.map((id) => {
    const statusId = statusOf.get(id);
    if (statusId === undefined) throw new Error('volume list with no initial status');
    return { id, statusId };
  });
}

async function allocateRefs(tx: Transaction, workspaceId: string, count: number): Promise<number> {
  const rows = await tx
    .insert(refCounters)
    .values({ workspaceId, prefix: TASK_REF_PREFIX, nextNumber: count + 1 })
    .onConflictDoUpdate({ target: [refCounters.workspaceId, refCounters.prefix], set: { nextNumber: sql`${refCounters.nextNumber} + ${count}` } })
    .returning({ nextNumber: refCounters.nextNumber });
  const row = rows[0];
  if (row === undefined) throw new Error('the ref counter did not return the number');
  return row.nextNumber - count;
}

async function lastPositions(tx: Transaction, workspaceId: string, listIds: readonly string[]): Promise<Map<string, string>> {
  const rows = await tx
    .select({ listId: tasks.listId, position: sql<string>`max(${tasks.position} collate "C")` })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.listId, [...listIds])))
    .groupBy(tasks.listId);
  return new Map(rows.map((row) => [row.listId, row.position]));
}

export async function seedVolume(connection: DbConnection, options: SeedVolumeOptions): Promise<SeedVolumeResult> {
  const { workspaceId } = options;
  const plan = planVolume(options);
  const batchSize = options.batchSize ?? 250;
  const actorId = await userActorOf(connection, workspaceId);
  const { spaceId, volumeLists } = await connection.db.transaction(async (tx) => {
    const space = await ensureSpace(tx, workspaceId);
    return { spaceId: space, volumeLists: await ensureLists(tx, workspaceId, space, plan) };
  });

  const existingTitles = new Set(
    (await connection.db
      .select({ title: items.title })
      .from(items)
      .where(and(eq(items.workspaceId, workspaceId), eq(items.type, 'task'), like(items.title, `${VOLUME_PREFIX} %`)))).map((row) => row.title),
  );
  const pending = plan.tasks.filter((task) => !existingTitles.has(task.title));
  let activityCreated = 0;
  for (let start = 0; start < pending.length; start += batchSize) {
    const batch = pending.slice(start, start + batchSize);
    activityCreated += await connection.db.transaction(async (tx) => {
      const firstRef = await allocateRefs(tx, workspaceId, batch.length);
      const positions = await lastPositions(
        tx,
        workspaceId,
        volumeLists.map((list) => list.id),
      );
      const rows = batch.map((task, offset) => {
        const list = volumeLists[task.listIndex];
        if (list === undefined) throw new Error('volume task with no list');
        const position = positionAfter(positions.get(list.id) ?? null);
        positions.set(list.id, position);
        return { task, list, position, ref: `${TASK_REF_PREFIX}-${String(firstRef + offset)}`, description: volumeDescription(plan, task) };
      });
      const createdItems = await tx
        .insert(items)
        .values(rows.map((row) => ({ workspaceId, type: 'task' as const, title: row.task.title, ref: row.ref, revision: row.task.activities, authorActorId: actorId })))
        .returning({ id: items.id });
      const ids = createdItems.map((item) => item.id);
      await tx.insert(tasks).values(
        rows.map((row, index) => ({
          itemId: ids[index] ?? '',
          workspaceId,
          listId: row.list.id,
          descriptionMd: row.description,
          statusId: row.list.statusId,
          priority: priorityAt(row.task.activities - 1),
          position: row.position,
          tsv: searchVector(row.task.title, row.description),
        })),
      );
      const entries = rows.flatMap((row, index) =>
        Array.from({ length: row.task.activities }, (_unused, step) => ({
          workspaceId,
          actorId,
          itemId: ids[index] ?? '',
          operation: step === 0 ? CREATE_TASK_OPERATION : UPDATE_TASK_OPERATION,
          before: step === 0 ? null : { priority: priorityAt(step - 1) },
          after: step === 0 ? { id: ids[index], ref: row.ref, title: row.task.title, listId: row.list.id, revision: 1 } : { priority: priorityAt(step) },
          revision: step + 1,
        })),
      );
      for (let from = 0; from < entries.length; from += 2000) await tx.insert(activity).values(entries.slice(from, from + 2000));
      return entries.length;
    });
  }
  return {
    workspaceId,
    spaceId,
    listIds: volumeLists.map((list) => list.id),
    tasksCreated: pending.length,
    tasksExisting: plan.tasks.length - pending.length,
    activityCreated,
  };
}

const MIB = 1024 * 1024;
const FILE_WORDS = ['resume', 'client', 'delivery', 'review', 'meeting', 'proposal', 'contract', 'budget', 'deadline', 'team', 'staging', 'measurement'];

export const FILE_SIZES: readonly number[] = Array.from({ length: 8 }, (_unused, index) => Math.round((2 + (8 * index) / 7) * MIB));
export const TEXT_SIZE = MIB;

export function asciiText(size: number, seed: number): string {
  const parts: string[] = [];
  let length = 0;
  let index = seed;
  while (length < size) {
    const word = FILE_WORDS[index % FILE_WORDS.length] ?? 'text';
    length += parts.length === 0 ? word.length : word.length + 1;
    parts.push(word);
    index = (index * 31 + 7) % 1_000_003;
  }
  return parts.join(' ').slice(0, size);
}

export function volumePdf(size: number, seed: number): Uint8Array {
  const pages = Array.from({ length: 60 }, (_page, page) => ({ lines: Array.from({ length: 45 }, (_line, line) => asciiText(80, seed + page * 45 + line)) }));
  const base = buildPdf(pages).length;
  let padding = Math.max(0, size - base);
  let pdf = buildPdf(pages, { paddingBytes: padding });
  while (pdf.length > size && padding > 0) {
    padding = Math.max(0, padding - (pdf.length - size));
    pdf = buildPdf(pages, { paddingBytes: padding });
  }
  return pdf;
}

export function volumeDocx(size: number, seed: number): Uint8Array {
  const text = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, 'utf8'));
  const body = Array.from({ length: 2000 }, (_unused, index) => docxParagraph(asciiText(400, seed + index), index % 50 === 0 ? { style: 'Heading1' } : {})).join('');
  const entries = [
    { name: '[Content_Types].xml', data: text('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/document.xml', data: text(docxDocumentXml(body)) },
  ];
  const build = (padding: number): Uint8Array => buildZip([...entries, { name: 'word/media/image1.png', data: new Uint8Array(randomBytes(padding)), stored: true }]);
  let padding = Math.max(0, size - buildZip(entries).length);
  let docx = build(padding);
  while (docx.length > size && padding > 0) {
    padding = Math.max(0, padding - (docx.length - size));
    docx = build(padding);
  }
  return docx;
}

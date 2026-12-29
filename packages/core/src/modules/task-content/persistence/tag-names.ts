import { Tag, type ExecutionContext } from '@physalis/contracts';
import { activity, itemTags, tags } from '@physalis/db';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CREATE_TAG_OPERATION } from '../domain/tags.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const CREATED_TAG_COLOR = 'gray';

async function tagIdByName(tx: Transaction, ctx: ExecutionContext, name: string): Promise<string | undefined> {
  const [row] = await tx
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.workspaceId, ctx.workspaceId), sql`lower(${tags.name}) = lower(${name})`));
  return row?.id;
}

export async function ensureTagIdsByName(
  tx: Transaction,
  ctx: ExecutionContext,
  names: readonly string[],
  origin: { readonly traceId: string | null; readonly sessionId: string | null },
): Promise<string[]> {
  const ids: string[] = [];
  const add = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const name of names) {
    const existing = await tagIdByName(tx, ctx, name);
    if (existing !== undefined) {
      add(existing);
      continue;
    }
    const [inserted] = await tx
      .insert(tags)
      .values({ workspaceId: ctx.workspaceId, name, color: CREATED_TAG_COLOR })
      .onConflictDoNothing()
      .returning({ id: tags.id, name: tags.name, color: tags.color });
    if (inserted === undefined) {
      add(z.uuid().parse(await tagIdByName(tx, ctx, name)));
      continue;
    }
    add(inserted.id);
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: CREATE_TAG_OPERATION,
      itemId: null,
      before: null,
      after: Tag.parse(inserted),
      revision: null,
      traceId: origin.traceId,
      sessionId: origin.sessionId,
    });
  }
  return ids;
}

export async function applyTagIds(tx: Transaction, ctx: ExecutionContext, itemId: string, tagIds: readonly string[]): Promise<void> {
  if (tagIds.length === 0) return;
  await tx.insert(itemTags).values(tagIds.map((tagId, position) => ({ workspaceId: ctx.workspaceId, itemId, tagId, position })));
}

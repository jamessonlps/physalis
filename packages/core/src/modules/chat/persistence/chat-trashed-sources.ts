import type { ChatMessageOutput, ChatTaskEdit } from '@physalis/contracts';
import { items } from '@physalis/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Transaction } from '../../../shared/persistence/index.ts';

const Live = z.object({ ref: z.string() });

function citedTaskRefs(outputs: readonly ChatMessageOutput[]): string[] {
  return [
    ...new Set(
      outputs.flatMap((output) => [
        ...(output.citations ?? []).flatMap((citation) => (citation.kind === 'task' || citation.kind === 'doc' ? [citation.ref] : [])),
        ...(output.tasks ?? []).map((card) => card.ref),
        ...(output.edits ?? []).flatMap((edit) => [edit.ref, ...(edit.occurrence === undefined ? [] : [edit.occurrence.ref])]),
      ]),
    ),
  ];
}

function hideEdit(edit: ChatTaskEdit, hidden: (ref: string) => boolean): ChatTaskEdit {
  const occurrence = edit.occurrence === undefined || !hidden(edit.occurrence.ref) ? edit.occurrence : { ...edit.occurrence, title: edit.occurrence.ref };
  return { ...edit, ...(hidden(edit.ref) ? { title: edit.ref } : {}), ...(occurrence === undefined ? {} : { occurrence }) };
}

export async function hideTrashedTaskSources(tx: Transaction, workspaceId: string, outputs: readonly ChatMessageOutput[]): Promise<ChatMessageOutput[]> {
  const refs = citedTaskRefs(outputs);
  if (refs.length === 0) return [...outputs];
  const live = new Set(
    (
      await tx
        .select({ ref: items.ref })
        .from(items)
        .where(and(eq(items.workspaceId, workspaceId), inArray(items.type, ['task', 'doc']), inArray(items.ref, refs), isNull(items.deletedAt)))
    ).map((row) => Live.parse(row).ref),
  );
  const hidden = (ref: string) => !live.has(ref);
  return outputs.map((output) => ({
    ...output,
    ...(output.citations === undefined
      ? {}
      : {
          citations: output.citations.map((citation) =>
            (citation.kind === 'task' || citation.kind === 'doc') && hidden(citation.ref) ? { ...citation, title: citation.ref, excerpt: '', where: null } : citation,
          ),
        }),
    ...(output.tasks === undefined ? {} : { tasks: output.tasks.map((card) => (hidden(card.ref) ? { ...card, title: card.ref } : card)) }),
    ...(output.edits === undefined ? {} : { edits: output.edits.map((edit) => hideEdit(edit, hidden)) }),
  }));
}

import { chunks, projectionState } from '@physalis/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FileTextChunk } from '../domain/file-text.ts';
import type { Executor } from './embedding-spaces.ts';
import { PROJECTION } from './indexing.ts';

export interface PublishedFileChunks {
  readonly generation: number | null;
  readonly chunks: readonly FileTextChunk[];
}

const ChunkRow = z.object({
  ordinal: z.int(),
  text: z.string(),
  extraction: z.string().nullable(),
  truncated: z.string().nullable(),
});

export async function readPublishedFileChunks(executor: Executor, workspaceId: string, fileId: string): Promise<PublishedFileChunks> {
  const [state] = await executor
    .select({ generation: projectionState.publishedGeneration })
    .from(projectionState)
    .where(and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, fileId), eq(projectionState.projection, PROJECTION)));
  const generation = state?.generation ?? null;
  if (generation === null) return { generation: null, chunks: [] };
  const rows = await executor
    .select({
      ordinal: chunks.ordinal,
      text: chunks.text,
      extraction: sql<string | null>`${chunks.metadata}->>'extraction'`,
      truncated: sql<string | null>`${chunks.metadata}->>'truncated'`,
    })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, workspaceId), eq(chunks.itemId, fileId), eq(chunks.generation, generation)))
    .orderBy(asc(chunks.ordinal));
  return {
    generation,
    chunks: rows.map((raw) => {
      const row = ChunkRow.parse(raw);
      return { ordinal: row.ordinal, text: row.text, extraction: row.extraction, truncated: row.truncated === 'true' };
    }),
  };
}

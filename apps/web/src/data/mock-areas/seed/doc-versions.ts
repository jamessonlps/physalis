import { blocksOf, type MockDocVersion } from '../doc-versions-sim';

export interface SeedUndoneSession {
  readonly name: string;
  readonly agentId: string;
}

export const SEED_UNDONE_TEXT = 'Text appended by the session.';

export function seedVersions(
  doc: { contentMd: string; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string },
  agent: boolean,
  undone: SeedUndoneSession | null = null,
): MockDocVersion[] {
  const blocks = blocksOf(doc.contentMd);
  const first: MockDocVersion = {
    id: 'v-1',
    seq: 1,
    source: 'baseline',
    authorIds: [doc.createdBy],
    createdAt: doc.createdAt,
    contentMd: blocks.slice(0, Math.max(1, blocks.length - 1)).join('\n\n'),
    restoredFrom: null,
  };
  const second: MockDocVersion = {
    id: 'v-2',
    seq: 2,
    source: agent ? 'mcp' : 'editor',
    authorIds: [doc.updatedBy],
    createdAt: doc.updatedAt,
    contentMd: doc.contentMd,
    restoredFrom: null,
  };
  const base = first.contentMd === second.contentMd ? [first] : [first, second];
  if (undone === null) return base;
  const seq = base.length + 1;
  const written: MockDocVersion = {
    id: `v-${String(seq)}`,
    seq,
    source: 'mcp',
    authorIds: [undone.agentId],
    createdAt: doc.updatedAt,
    contentMd: `${doc.contentMd}\n\n${SEED_UNDONE_TEXT}`,
    restoredFrom: null,
  };
  const back: MockDocVersion = {
    id: `v-${String(seq + 1)}`,
    seq: seq + 1,
    source: 'undo',
    authorIds: [doc.createdBy],
    createdAt: doc.updatedAt,
    contentMd: doc.contentMd,
    restoredFrom: null,
    undoneSession: undone.name,
  };
  return [...base, written, back];
}

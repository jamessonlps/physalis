import { createHash } from 'node:crypto';
import type { ActorId, DocBlockDigest, DocOperationId } from '@physalis/contracts';
import type { CollabOperationContent, CollabStoreInput, CollabVersionContent } from '@physalis/core';

export const TEST_SERIALIZER_VERSION = 2;

function fingerprint(markdown: string): string {
  return createHash('sha256').update(`p\0${markdown}`, 'utf8').digest('hex').slice(0, 16);
}

export function versionContent(projectionMd: string): CollabVersionContent {
  const parts = projectionMd.split(/\n{2,}/).map((part) => part.trim()).filter((part) => part !== '');
  const digest: DocBlockDigest[] = parts.map((markdown, index) => ({ id: `b${String(index)}-${fingerprint(markdown)}`, fingerprint: fingerprint(markdown), markdown }));
  return { projectionMd, blocks: parts.map((text, index) => ({ type: 'p', id: digest[index]?.id, children: [{ text }] })), digest };
}

export function operationContent(
  operationId: DocOperationId,
  before: string,
  after: string,
  authorsBefore: readonly ActorId[] = [],
): CollabOperationContent {
  return { operationId, before: versionContent(before), authorsBefore, after: versionContent(after) };
}

type LegacyStoreInput = Omit<CollabStoreInput, 'blocks' | 'digest' | 'serializerVersion' | 'authors' | 'operationContents'> &
  Partial<Pick<CollabStoreInput, 'authors' | 'operationContents'>>;

export function collabStoreInput(input: LegacyStoreInput): CollabStoreInput {
  const content = versionContent(input.projectionMd);
  return {
    ...input,
    blocks: content.blocks,
    digest: content.digest,
    serializerVersion: TEST_SERIALIZER_VERSION,
    authors: input.authors ?? [],
    operationContents: input.operationContents ?? input.appliedOperationIds.map((id) => operationContent(id, input.projectionMd, input.projectionMd)),
  };
}

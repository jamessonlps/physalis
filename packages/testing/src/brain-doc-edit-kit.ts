import { ActorId, DocOperationId, WorkspaceId, type ChatDocEdit, type ChatDocEditInput, type DocId, type DocOperationError } from '@physalis/contracts';
import type { Database } from '@physalis/db';
import type { ApiCore, CollabDocKey, CollabStore } from '@physalis/core';
import { randomBytes, randomUUID } from 'node:crypto';
import { createChatConversation, insertChatMessage } from './brain-chat-factories.ts';
import type { CoreFixture } from './core-fixtures.ts';
import { collabStoreInput, operationContent, TEST_SERIALIZER_VERSION, versionContent } from './doc-version-fixtures.ts';

export interface BrainAnswer {
  readonly conversationId: string;
  readonly messageId: string;
}

export interface KitDoc extends CollabDocKey {
  readonly id: DocId;
  readonly ref: string;
}

export interface QueuedBrainEdit {
  readonly operationId: DocOperationId;
  readonly card: ChatDocEdit;
}

export interface BrainDocEditKit {
  newDoc(contentMd: string, title?: string): Promise<KitDoc>;
  streamingAnswer(authorActorId?: string): Promise<BrainAnswer>;
  edit(answer: BrainAnswer, seq: number, input: ChatDocEditInput): Promise<QueuedBrainEdit>;
  applies(doc: KitDoc, operationId: string, after: string): Promise<void>;
  personTypes(doc: KitDoc, markdown: string): Promise<void>;
  fails(doc: KitDoc, operationId: string, code: DocOperationError): Promise<void>;
  markdownOf(doc: KitDoc): string;
}

export type KitWorld = Pick<CoreFixture, 'workspaceId' | 'actorId' | 'spaceId' | 'ctx'>;

export function brainDocEditKit(input: { readonly db: Database; readonly core: ApiCore; readonly store: CollabStore; readonly fx: () => KitWorld }): BrainDocEditKit {
  const { db, core, store } = input;
  const live = new Map<string, string>();
  const write = async (doc: KitDoc, markdown: string, applied: readonly DocOperationId[], before: string, authors: readonly ActorId[]) => {
    const stored = await store.store(
      collabStoreInput({
        workspaceId: doc.workspaceId,
        docItemId: doc.docItemId,
        state: new Uint8Array(randomBytes(16)),
        projectionMd: markdown,
        appliedOperationIds: [...applied],
        schemaVersion: 2,
        authors: [...authors],
        operationContents: applied.map((id) => operationContent(id, before, markdown)),
      }),
    );
    if (stored.kind === 'stored') {
      const content = versionContent(markdown);
      await store.publishProjection({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, revision: stored.revision, projectionMd: markdown, blocksJson: content.blocks, serializerVersion: TEST_SERIALIZER_VERSION });
    }
    live.set(doc.docItemId, markdown);
  };
  return {
    newDoc: async (contentMd, title = 'Plan') => {
      const fx = input.fx();
      const { response } = await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId }, contentMd }, randomUUID());
      const doc: KitDoc = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id, id: response.id, ref: response.ref };
      await store.storeBaseline({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, ...versionContent(contentMd), schemaVersion: 2, serializerVersion: TEST_SERIALIZER_VERSION });
      live.set(doc.docItemId, contentMd);
      return doc;
    },
    streamingAnswer: async (authorActorId) => {
      const fx = input.fx();
      const author = authorActorId ?? fx.actorId;
      const { item } = await createChatConversation(db, { workspaceId: fx.workspaceId, authorActorId: author, title: 'Edit doc' });
      await insertChatMessage(db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: author, parts: [{ type: 'text', text: 'edit the doc' }] });
      const answer = await insertChatMessage(db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
      return { conversationId: item.id, messageId: answer.id };
    },
    edit: async (answer, seq, editInput) => {
      const result = await core.applyChatDocEdit(input.fx().ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, editInput, { hideLocalOnly: true });
      if (result.kind !== 'queued') throw new Error(`the Brain edit did not go to the queue: ${result.kind}`);
      return { operationId: result.operationId, card: result.edit };
    },
    applies: (doc, operationId, after) => write(doc, after, [DocOperationId.parse(operationId)], live.get(doc.docItemId) ?? '', []),
    personTypes: (doc, markdown) => write(doc, markdown, [], live.get(doc.docItemId) ?? '', [ActorId.parse(input.fx().actorId)]),
    fails: (doc, operationId, code) => store.failOperation({ workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: DocOperationId.parse(operationId), code }),
    markdownOf: (doc) => live.get(doc.docItemId) ?? '',
  };
}

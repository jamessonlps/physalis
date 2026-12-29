import type { HierarchyOutput, DocSummary as ApiDocSummary, DocOutput as ApiDocOutput } from '@physalis/contracts';
import type { DocSummary, DocDetail } from '@physalis/ui';

import { unknownActor, type ActorDirectory } from './actors';
import { pathOfNode } from './hierarchy';

export interface DocContext {
  hierarchy: HierarchyOutput;
  actors: ActorDirectory;
}

export function toDocSummary(doc: ApiDocSummary, context: DocContext): DocSummary {
  return {
    id: doc.ref,
    title: doc.title,
    location: pathOfNode(context.hierarchy, doc.location.kind, doc.location.id) ?? [],
    excerpt: doc.excerpt,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedByActorId === null ? unknownActor('') : context.actors.get(doc.updatedByActorId),
    editors: doc.agentEditors.map((editor) => ({ actor: { ...context.actors.get(editor.actorId), kind: 'agent' }, since: editor.since })),
    source: null,
    wordCount: doc.wordCount,
  };
}

export function toDocDetail(doc: ApiDocOutput, context: DocContext): DocDetail {
  return {
    ...toDocSummary(doc, context),
    contentMd: doc.contentMd,
    createdBy: context.actors.get(doc.createdByActorId),
    createdAt: doc.createdAt,
    tags: [],
    attachments: [],
  };
}

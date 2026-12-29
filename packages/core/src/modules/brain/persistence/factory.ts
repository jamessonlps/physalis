import { releaseAiCall, reserveAiCall, settleAiCall } from '../../ai/index.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';
import type { BrainCore } from '../domain/port.ts';
import { SEARCH_SEMANTIC_TIMEOUT_MS } from '../domain/search-fusion.ts';
import type { EmbeddingPort, EmbeddingPortFactory } from './embedding-port.ts';
import { expandContext, readerContextScope } from './expand-context.ts';
import { listDocReferences, listItemReferences, listTaskDocs } from './item-references.ts';
import { listMentionCandidates } from './mention-candidates.ts';
import { searchHybrid } from './search-hybrid.ts';
import { searchTasks } from './search-tasks.ts';

export function createBrainCore({
  db,
  queryEmbedding,
  searchSemanticTimeoutMs,
}: Pick<CoreDeps, 'db'> & { readonly queryEmbedding: EmbeddingPortFactory | undefined; readonly searchSemanticTimeoutMs: number | undefined }): BrainCore {
  let queryPort: EmbeddingPort | undefined;
  const search = {
    queryPort: (): EmbeddingPort | undefined => {
      if (queryEmbedding === undefined) return undefined;
      queryPort ??= queryEmbedding({
        reserveAiCall: (context, input, now) => reserveAiCall(db, context, input, now),
        settleAiCall: (context, usageId, input, now) => settleAiCall(db, context, usageId, input, now),
        releaseAiCall: (context, usageId, input, now) => releaseAiCall(db, context, usageId, input, now),
      });
      return queryPort;
    },
    semanticTimeoutMs: searchSemanticTimeoutMs ?? SEARCH_SEMANTIC_TIMEOUT_MS,
  };
  return {
    searchTasks: (context, input) => searchTasks(db, context, input),
    search: (context, input, scope) => searchHybrid(db, context, input, scope, search),
    expandContext: (context, input) => expandContext(db, context, input, readerContextScope(db)),
    listItemReferences: (context, locator, input) => listItemReferences(db, context, locator, input),
    listTaskDocs: (context, task, input) => listTaskDocs(db, context, task, input),
    listDocReferences: (context, doc, input) => listDocReferences(db, context, doc, input),
    listMentionCandidates: (context, input) => listMentionCandidates(db, context, input),
  };
}

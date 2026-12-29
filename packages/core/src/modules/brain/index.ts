export { EMBEDDING_METRIC, PREPARATION_VERSION } from './domain/chunking.ts';
export type { ContextCandidate, ContextScope } from './domain/context-expansion.ts';
export { SearchCursorKey } from './domain/cursor.ts';
export { fileTextFromChunks } from './domain/file-text.ts';
export type { FileText, FileTextChunk } from './domain/file-text.ts';
export { wikilinkKey } from './domain/link-extraction.ts';
export type { BrainCore } from './domain/port.ts';
export { SEARCH_SEMANTIC_TIMEOUT_MS } from './domain/search-fusion.ts';
export { stripMarkdown } from './domain/search-snippet.ts';
export { normalizeSearchInput } from './domain/search.ts';
export type {
  EmbeddingBudget,
  EmbeddingPort,
  EmbeddingPortFactory,
  EmbeddingScope,
  EmbeddingSpaceConfig,
} from './persistence/embedding-port.ts';
export type { Executor } from './persistence/embedding-spaces.ts';
export { recordEvalRun } from './persistence/eval-runs.ts';
export { expandContext } from './persistence/expand-context.ts';
export { extractWorkspace, workspacesWithExtractableFiles } from './persistence/extract.ts';
export { createBrainCore } from './persistence/factory.ts';
export { readPublishedFileChunks } from './persistence/file-text.ts';
export type { PublishedFileChunks } from './persistence/file-text.ts';
export { indexItem, isIndexingStale } from './persistence/indexing.ts';
export { extractLinks, linkWorkspace } from './persistence/link-extraction.ts';
export { listDocReferences, listItemReferences, listTaskDocs, readItemReferences } from './persistence/item-references.ts';
export { listMentionCandidates } from './persistence/mention-candidates.ts';
export { reindexWorkspace, workspacesToReindex } from './persistence/reindex.ts';
export { searchHybrid } from './persistence/search-hybrid.ts';
export { anyWordQuery } from './persistence/search-query.ts';
export { searchTasks } from './persistence/search-tasks.ts';

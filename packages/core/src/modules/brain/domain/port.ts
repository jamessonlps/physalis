import type {
  ExecutionContextInput,
  ExpandContextInput,
  ExpandContextOutput,
  ItemReferencesInput,
  ItemReferencesOutput,
  MentionCandidatesInput,
  MentionCandidatesOutput,
  SearchInput,
  SearchPage,
  SearchTasksInput,
  SearchTasksPage,
} from '@physalis/contracts';

import type { SearchScope } from './results.ts';

export interface BrainCore {
  searchTasks(context: ExecutionContextInput, input: SearchTasksInput): Promise<SearchTasksPage>;
  search(context: ExecutionContextInput, input: SearchInput, scope?: SearchScope): Promise<SearchPage>;
  expandContext(context: ExecutionContextInput, input: ExpandContextInput): Promise<ExpandContextOutput>;
  listItemReferences(context: ExecutionContextInput, locator: string, input: ItemReferencesInput): Promise<ItemReferencesOutput>;
  listTaskDocs(context: ExecutionContextInput, task: string, input: Omit<ItemReferencesInput, 'kind'>): Promise<ItemReferencesOutput>;
  listDocReferences(context: ExecutionContextInput, doc: string, input: ItemReferencesInput): Promise<ItemReferencesOutput>;
  listMentionCandidates(context: ExecutionContextInput, input: MentionCandidatesInput): Promise<MentionCandidatesOutput>;
}

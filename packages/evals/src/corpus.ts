import { createHash } from 'node:crypto';
import { EvalCategory, STATUS_GROUPS, SEARCH_KINDS } from '@physalis/contracts';
import { canonicalJson } from '@physalis/core';
import { z } from 'zod';

const Key = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const Text = z.string().trim().min(1);

export const CorpusList = z.strictObject({ key: Key, name: Text });

export const CorpusItem = z.strictObject({
  key: Key,
  kind: z.enum(['task', 'doc']),
  list: Key,
  title: Text,
  body: z.string(),
  status: z.enum(['open', 'closed']).optional(),
});
export type CorpusItem = z.infer<typeof CorpusItem>;

export const CorpusFilters = z.strictObject({
  lists: z.array(Key).min(1).optional(),
  statusGroups: z.array(z.enum(STATUS_GROUPS)).min(1).optional(),
  kinds: z.array(z.enum(SEARCH_KINDS)).min(1).optional(),
});
export type CorpusFilters = z.infer<typeof CorpusFilters>;

export const CorpusQuestion = z.strictObject({
  id: Key,
  category: EvalCategory,
  text: Text,
  query: Text,
  expected: z.array(Key),
  avoid: z.array(Key).optional(),
  filters: CorpusFilters.optional(),
});
export type CorpusQuestion = z.infer<typeof CorpusQuestion>;

export const Corpus = z.strictObject({
  version: z.literal(1),
  lists: z.array(CorpusList).min(1),
  items: z.array(CorpusItem).min(1),
  questions: z.array(CorpusQuestion).min(1),
});
export type Corpus = z.infer<typeof Corpus>;

const LITERAL_REF = /\b(TASK|DOC)-\d+\b/i;

export function corpusIssues(corpus: Corpus): string[] {
  const issues: string[] = [];
  const lists = new Set(corpus.lists.map((list) => list.key));
  const items = new Set(corpus.items.map((item) => item.key));
  const repeated = (keys: readonly string[]) => keys.filter((key, index) => keys.indexOf(key) !== index);
  for (const key of repeated(corpus.lists.map((list) => list.key))) issues.push(`repeated list: ${key}`);
  for (const key of repeated(corpus.items.map((item) => item.key))) issues.push(`repeated item: ${key}`);
  for (const key of repeated(corpus.questions.map((question) => question.id))) issues.push(`repeated question: ${key}`);
  for (const item of corpus.items) if (!lists.has(item.list)) issues.push(`${item.key}: list ${item.list} does not exist`);
  for (const question of corpus.questions) {
    const where = question.id;
    for (const key of [...question.expected, ...(question.avoid ?? [])]) if (!items.has(key)) issues.push(`${where}: item ${key} does not exist`);
    for (const key of question.filters?.lists ?? []) if (!lists.has(key)) issues.push(`${where}: list ${key} does not exist`);
    if (LITERAL_REF.test(question.query)) issues.push(`${where}: the query carries a literal ref`);
    const expected = question.expected.length;
    if (question.category === 'false_premise' && expected > 0) issues.push(`${where}: false premise with an expected item`);
    if (question.category !== 'false_premise' && expected === 0) issues.push(`${where}: no expected item`);
    if (question.category === 'multi_source' && expected < 2) issues.push(`${where}: multiple sources with fewer than 2 expected items`);
    if (question.category === 'obsolete' && (question.avoid ?? []).length === 0) issues.push(`${where}: obsolete with no item to avoid`);
    if (question.category === 'filtered' && question.filters === undefined) issues.push(`${where}: filtered with no filter`);
  }
  return issues;
}

export function parseCorpus(value: unknown): Corpus {
  const corpus = Corpus.parse(value);
  const issues = corpusIssues(corpus);
  if (issues.length > 0) throw new Error(`invalid corpus:\n${issues.join('\n')}`);
  return corpus;
}

export function datasetHash(corpus: Corpus): string {
  return createHash('sha256').update(canonicalJson(corpus), 'utf8').digest('hex');
}

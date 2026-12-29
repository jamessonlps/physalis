import { m } from '@physalis/i18n';
import {
  AtSignIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  MinusIcon,
  PilcrowIcon,
  QuoteIcon,
  SquareCodeIcon,
  TableIcon,
  type LucideIcon,
} from 'lucide-react';

export type DocBlockKind = 'paragraph' | 'h1' | 'h2' | 'h3' | 'ul' | 'ol' | 'todo' | 'quote' | 'code' | 'table';

export type DocBlockAction =
  | { kind: 'block'; block: DocBlockKind }
  | { kind: 'divider' }
  | { kind: 'mention' };

export type DocBlockGroup = 'text' | 'lists' | 'insert';

export interface DocBlockEntry {
  id: string;
  label: string;
  description: string;
  group: DocBlockGroup;
  keywords: readonly string[];
  icon: LucideIcon;
  hint?: string;
  action: DocBlockAction;
}

export const DOC_BLOCK_GROUPS: readonly { id: DocBlockGroup; label: string }[] = [
  { id: 'text', label: m.docs.blockGroupText },
  { id: 'lists', label: m.docs.blockGroupLists },
  { id: 'insert', label: m.docs.blockGroupInsert },
];

export const DOC_BLOCK_CATALOG: readonly DocBlockEntry[] = [
  {
    id: 'paragraph',
    label: m.docs.blockParagraph,
    description: m.docs.blockParagraphDescription,
    group: 'text',
    keywords: m.docs.blockParagraphKeywords.split(','),
    icon: PilcrowIcon,
    action: { kind: 'block', block: 'paragraph' },
  },
  {
    id: 'h1',
    label: m.docs.blockHeading1,
    description: m.docs.blockHeading1Description,
    group: 'text',
    keywords: m.docs.blockHeading1Keywords.split(','),
    icon: Heading1Icon,
    hint: '#',
    action: { kind: 'block', block: 'h1' },
  },
  {
    id: 'h2',
    label: m.docs.blockHeading2,
    description: m.docs.blockHeading2Description,
    group: 'text',
    keywords: m.docs.blockHeading2Keywords.split(','),
    icon: Heading2Icon,
    hint: '##',
    action: { kind: 'block', block: 'h2' },
  },
  {
    id: 'h3',
    label: m.docs.blockHeading3,
    description: m.docs.blockHeading3Description,
    group: 'text',
    keywords: m.docs.blockHeading3Keywords.split(','),
    icon: Heading3Icon,
    hint: '###',
    action: { kind: 'block', block: 'h3' },
  },
  {
    id: 'quote',
    label: m.docs.blockQuote,
    description: m.docs.blockQuoteDescription,
    group: 'text',
    keywords: m.docs.blockQuoteKeywords.split(','),
    icon: QuoteIcon,
    hint: '>',
    action: { kind: 'block', block: 'quote' },
  },
  {
    id: 'code',
    label: m.docs.blockCode,
    description: m.docs.blockCodeDescription,
    group: 'text',
    keywords: m.docs.blockCodeKeywords.split(','),
    icon: SquareCodeIcon,
    hint: '```',
    action: { kind: 'block', block: 'code' },
  },
  {
    id: 'ul',
    label: m.docs.blockBulleted,
    description: m.docs.blockBulletedDescription,
    group: 'lists',
    keywords: m.docs.blockBulletedKeywords.split(','),
    icon: ListIcon,
    hint: '-',
    action: { kind: 'block', block: 'ul' },
  },
  {
    id: 'ol',
    label: m.docs.blockNumbered,
    description: m.docs.blockNumberedDescription,
    group: 'lists',
    keywords: m.docs.blockNumberedKeywords.split(','),
    icon: ListOrderedIcon,
    hint: '1.',
    action: { kind: 'block', block: 'ol' },
  },
  {
    id: 'todo',
    label: m.docs.blockTodo,
    description: m.docs.blockTodoDescription,
    group: 'lists',
    keywords: m.docs.blockTodoKeywords.split(','),
    icon: ListTodoIcon,
    hint: '[]',
    action: { kind: 'block', block: 'todo' },
  },
  {
    id: 'table',
    label: m.docs.blockTable,
    description: m.docs.blockTableDescription,
    group: 'insert',
    keywords: m.docs.blockTableKeywords.split(','),
    icon: TableIcon,
    action: { kind: 'block', block: 'table' },
  },
  {
    id: 'divider',
    label: m.docs.blockDivider,
    description: m.docs.blockDividerDescription,
    group: 'insert',
    keywords: m.docs.blockDividerKeywords.split(','),
    icon: MinusIcon,
    hint: '---',
    action: { kind: 'divider' },
  },
  {
    id: 'mention',
    label: m.docs.blockMention,
    description: m.docs.blockMentionDescription,
    group: 'insert',
    keywords: m.docs.blockMentionKeywords.split(','),
    icon: AtSignIcon,
    hint: '@',
    action: { kind: 'mention' },
  },
];

export function blockKindEntries(catalog: readonly DocBlockEntry[]): { entry: DocBlockEntry; block: DocBlockKind }[] {
  return catalog.flatMap((entry) => (entry.action.kind === 'block' ? [{ entry, block: entry.action.block }] : []));
}

export function groupDocBlocks(entries: readonly DocBlockEntry[]): { id: DocBlockGroup; label: string; entries: DocBlockEntry[] }[] {
  return DOC_BLOCK_GROUPS.map((group) => ({ ...group, entries: entries.filter((entry) => entry.group === group.id) })).filter(
    (group) => group.entries.length > 0,
  );
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function termRank(entry: DocBlockEntry, term: string): 0 | 1 | 2 | null {
  const label = fold(entry.label);
  if (label.startsWith(term)) return 0;
  if (label.split(/\s+/).some((word) => word.startsWith(term))) return 1;
  if (entry.keywords.some((keyword) => fold(keyword).startsWith(term))) return 2;
  return null;
}

function matchesPhrase(entry: DocBlockEntry, terms: readonly string[]): boolean {
  if (terms.length < 2) return false;
  const phrase = terms.join(' ');
  return entry.keywords.some((keyword) => fold(keyword).startsWith(phrase));
}

export function searchDocBlocks(catalog: readonly DocBlockEntry[], query: string): DocBlockEntry[] {
  const terms = fold(query).split(/\s+/).filter((term) => term !== '');
  if (terms.length === 0) return [...catalog];
  const ranked: { entry: DocBlockEntry; rank: number; index: number }[] = [];
  catalog.forEach((entry, index) => {
    let worst = 0;
    for (const term of terms) {
      const rank = termRank(entry, term) ?? (matchesPhrase(entry, terms) ? 2 : null);
      if (rank === null) return;
      worst = Math.max(worst, rank);
    }
    ranked.push({ entry, rank: worst, index });
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ entry }) => entry);
}

export interface BlockMenuTriggerFacts {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  collapsed: boolean;
  inCode: boolean;
  charBefore: string;
}

export function opensBlockMenu(facts: BlockMenuTriggerFacts): boolean {
  if (facts.key !== '/' || facts.ctrlKey || facts.metaKey || facts.altKey) return false;
  if (!facts.collapsed || facts.inCode) return false;
  return facts.charBefore === '' || /^\s$/u.test(facts.charBefore);
}

import { PilcrowIcon } from 'lucide-react';
import type { Descendant } from 'platejs';
import { describe, expect, it } from 'vitest';

import { DOC_NODE_ID_KEY, DOC_NODE_KEYS } from '#lib/doc-block-editor';

import {
  DOC_BLOCK_CATALOG,
  DOC_BLOCK_GROUPS,
  blockKindEntries,
  groupDocBlocks,
  opensBlockMenu,
  searchDocBlocks,
  type BlockMenuTriggerFacts,
  type DocBlockEntry,
} from './catalog.ts';
import { blockMenuFacts, executeBlockAction, setBlockKind, type DocBlockKind } from './commands.ts';
import { createDocBlockEditor, seedDocYDoc, type DocBlockEditorInstance } from './editor.ts';

const ALL_KINDS = ['paragraph', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'quote', 'code', 'table'] as const satisfies readonly DocBlockKind[];

function withoutBlockId(key: string, value: unknown): unknown {
  return key === DOC_NODE_ID_KEY ? undefined : value;
}

function labels(entries: readonly DocBlockEntry[]): string[] {
  return entries.map((entry) => entry.label);
}

function editorWith(nodes: Descendant[], path: number[] = [0, 0], offset = 2): DocBlockEditorInstance {
  const editor = createDocBlockEditor({ ydoc: seedDocYDoc(nodes) });
  editor.tf.select({ path, offset });
  return editor;
}

function elementTypes(nodes: readonly Descendant[]): string[] {
  return nodes.flatMap((node) => ('text' in node ? [] : [node.type, ...elementTypes(node.children)]));
}

describe('block editor: catalog', () => {
  it('[ui:blocks-catalog] the ids are unique and every DocBlockKind has exactly one block entry', () => {
    const ids = DOC_BLOCK_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    const kinds = blockKindEntries(DOC_BLOCK_CATALOG).map(({ block }) => block);
    expect([...kinds].sort()).toEqual([...ALL_KINDS].sort());
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it('[ui:blocks-catalog] the groups and the order follow the menu: "Text", "Lists" and "Insert"', () => {
    expect(DOC_BLOCK_GROUPS.map((group) => group.label)).toEqual(['Text', 'Lists', 'Insert']);
    const groups = groupDocBlocks(DOC_BLOCK_CATALOG);
    expect(groups.map((group) => [group.label, labels(group.entries)])).toEqual([
      ['Text', ['Text', 'Heading 1', 'Heading 2', 'Heading 3', 'Quote', 'Code']],
      ['Lists', ['Bulleted list', 'Numbered list', 'To-do list']],
      ['Insert', ['Table', 'Divider', 'Mention']],
    ]);
    expect(groups.flatMap((group) => group.entries)).toEqual([...DOC_BLOCK_CATALOG]);
    expect(groupDocBlocks(DOC_BLOCK_CATALOG.filter((entry) => entry.group === 'lists')).map((group) => group.id)).toEqual(['lists']);
  });

  it('[ui:blocks-catalog] every entry has interface text, an icon and lowercase keywords without accents', () => {
    for (const entry of DOC_BLOCK_CATALOG) {
      expect(entry.label, entry.id).not.toBe('');
      expect(entry.description.endsWith('.'), entry.id).toBe(true);
      expect(entry.keywords.length, entry.id).toBeGreaterThan(0);
      for (const keyword of entry.keywords) expect(keyword, entry.id).toBe(keyword.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase());
    }
  });

  it('[ui:blocks-catalog] the toolbar menu receives only the block entries, in catalog order', () => {
    const entries = blockKindEntries(DOC_BLOCK_CATALOG);
    expect(entries.map(({ entry }) => entry.action.kind)).toEqual(entries.map(() => 'block'));
    expect(entries.map(({ entry }) => entry.id)).toEqual(['paragraph', 'h1', 'h2', 'h3', 'quote', 'code', 'ul', 'ol', 'todo', 'table']);
    expect(labels(entries.map(({ entry }) => entry))).not.toContain('Divider');
    expect(labels(entries.map(({ entry }) => entry))).not.toContain('Mention');
    expect(entries.map(({ entry }) => entry.hint)).toEqual([undefined, '#', '##', '###', '>', '```', '-', '1.', '[]', undefined]);
  });

  it('[ui:blocks-catalog] each entry, run in an editor without a screen, produces only schema nodes', () => {
    const allowed = new Set<string>([
      DOC_NODE_KEYS.paragraph,
      ...DOC_NODE_KEYS.headings,
      DOC_NODE_KEYS.blockquote,
      DOC_NODE_KEYS.horizontalRule,
      DOC_NODE_KEYS.codeBlock,
      DOC_NODE_KEYS.codeLine,
      DOC_NODE_KEYS.table,
      DOC_NODE_KEYS.tableRow,
      DOC_NODE_KEYS.tableHeader,
      DOC_NODE_KEYS.tableCell,
      DOC_NODE_KEYS.link,
      DOC_NODE_KEYS.mention,
    ]);
    for (const entry of DOC_BLOCK_CATALOG) {
      const editor = editorWith([{ type: 'p', children: [{ text: 'text' }] }]);
      let opened = 0;
      executeBlockAction(editor, entry.action, () => {
        opened += 1;
      });
      expect(opened, entry.id).toBe(entry.action.kind === 'mention' ? 1 : 0);
      const types = elementTypes(editor.children);
      expect(types.length, entry.id).toBeGreaterThan(0);
      for (const type of types) expect(allowed.has(type), `${entry.id}: ${type}`).toBe(true);
    }
  });

  it('[ui:blocks-catalog] the block entry of each type produces the same as the toolbar command', () => {
    for (const { entry, block } of blockKindEntries(DOC_BLOCK_CATALOG)) {
      const viaCatalog = editorWith([{ type: 'p', children: [{ text: 'text' }] }]);
      executeBlockAction(viaCatalog, entry.action, () => undefined);
      const direct = editorWith([{ type: 'p', children: [{ text: 'text' }] }]);
      setBlockKind(direct, block);
      expect(JSON.stringify(viaCatalog.children, withoutBlockId), entry.id).toBe(JSON.stringify(direct.children, withoutBlockId));
    }
  });
});

describe('block editor: search', () => {
  const find = (query: string) => labels(searchDocBlocks(DOC_BLOCK_CATALOG, query));

  it('[ui:blocks-search] ignores case and accents', () => {
    expect(find('heading')).toEqual(['Heading 1', 'Heading 2', 'Heading 3']);
    expect(find('HÉADING')).toEqual(['Heading 1', 'Heading 2', 'Heading 3']);
    expect(find('QUOTE')).toEqual(['Quote']);
    expect(find('Code')).toEqual(['Code']);
  });

  it('[ui:blocks-search] finds by keyword', () => {
    expect(find('checklist')).toEqual(['To-do list']);
    expect(find('hr')).toEqual(['Divider']);
    expect(find('code')).toEqual(['Code']);
    expect(find('table')).toEqual(['Table']);
    expect(find('@')).toEqual(['Mention']);
    expect(find('separator')).toEqual(['Divider']);
    expect(find('heading')).toEqual(['Heading 1', 'Heading 2', 'Heading 3']);
  });

  it('[ui:blocks-search] finds by the start of another word in the label', () => {
    expect(find('numbered')).toEqual(['Numbered list']);
    expect(find('tasks')).toEqual(['To-do list']);
  });

  it('[ui:blocks-search] with several terms, each one has to match', () => {
    expect(find('head 2')).toEqual(['Heading 2']);
    expect(find('list num')).toEqual(['Numbered list']);
    expect(find('list xyz')).toEqual([]);
    expect(find('  head   3 ')).toEqual(['Heading 3']);
  });

  it('[ui:blocks-search] sorts by the start of the label, the start of another word and the keyword; on a tie, the catalog order applies', () => {
    expect(find('lis')).toEqual(['Bulleted list', 'Numbered list', 'To-do list']);
    const t = find('t');
    expect(t.slice(0, 5)).toEqual(['Text', 'To-do list', 'Table', 'Heading 1', 'Heading 2']);
    expect(find('tas')).toEqual(['To-do list']);
    const MODEL: DocBlockEntry = { id: 'm', label: 'm', description: 'm.', group: 'text', keywords: [], icon: PilcrowIcon, action: { kind: 'divider' } };
    const rank = searchDocBlocks(
      [
        { ...MODEL, id: 'a', label: 'Zeta', keywords: ['alfa'] },
        { ...MODEL, id: 'b', label: 'Zeta alfa', keywords: [] },
        { ...MODEL, id: 'c', label: 'Alfa', keywords: [] },
      ],
      'alf',
    );
    expect(rank.map((entry) => entry.id)).toEqual(['c', 'b', 'a']);
  });

  it('[ui:blocks-search] the empty query returns the whole catalog, in order, and groups it', () => {
    for (const query of ['', '   ']) {
      expect(searchDocBlocks(DOC_BLOCK_CATALOG, query)).toEqual([...DOC_BLOCK_CATALOG]);
    }
    expect(groupDocBlocks(searchDocBlocks(DOC_BLOCK_CATALOG, '')).map((group) => group.label)).toEqual(['Text', 'Lists', 'Insert']);
  });

  it('[ui:blocks-search] nothing found returns an empty list', () => {
    expect(find('xyz')).toEqual([]);
    expect(find('zzz 1')).toEqual([]);
  });
});

describe('block editor: trigger of the / menu', () => {
  const base: BlockMenuTriggerFacts = {
    key: '/',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    collapsed: true,
    inCode: false,
    charBefore: '',
  };

  it('[ui:blocks-trigger] opens at the start of the block and after a space', () => {
    expect(opensBlockMenu(base)).toBe(true);
    expect(opensBlockMenu({ ...base, charBefore: ' ' })).toBe(true);
    expect(opensBlockMenu({ ...base, charBefore: ' ' })).toBe(true);
  });

  it('[ui:blocks-trigger] does not open after a letter, a number, a colon or a slash', () => {
    for (const charBefore of ['e', 'u', '1', '2', ':', '/', '.', '￼']) {
      expect(opensBlockMenu({ ...base, charBefore }), charBefore).toBe(false);
    }
  });

  it('[ui:blocks-trigger] does not open with Ctrl, Meta or Alt, nor with any other key', () => {
    expect(opensBlockMenu({ ...base, ctrlKey: true })).toBe(false);
    expect(opensBlockMenu({ ...base, metaKey: true })).toBe(false);
    expect(opensBlockMenu({ ...base, altKey: true })).toBe(false);
    expect(opensBlockMenu({ ...base, key: '@' })).toBe(false);
    expect(opensBlockMenu({ ...base, key: 'a' })).toBe(false);
  });

  it('[ui:blocks-trigger] does not open with an extended selection or in code', () => {
    expect(opensBlockMenu({ ...base, collapsed: false })).toBe(false);
    expect(opensBlockMenu({ ...base, inCode: true })).toBe(false);
  });

  it('[ui:blocks-trigger] reads the editor facts: start of the block, after a space, after a letter and after a mention', () => {
    const key = { key: '/', ctrlKey: false, metaKey: false, altKey: false };
    const editor = editorWith([{ type: 'p', children: [{ text: 'e or' }] }], [0, 0], 0);
    expect(blockMenuFacts(editor, key)).toMatchObject({ collapsed: true, inCode: false, charBefore: '' });
    expect(opensBlockMenu(blockMenuFacts(editor, key))).toBe(true);
    editor.tf.select({ path: [0, 0], offset: 2 });
    expect(blockMenuFacts(editor, key).charBefore).toBe(' ');
    expect(opensBlockMenu(blockMenuFacts(editor, key))).toBe(true);
    editor.tf.select({ path: [0, 0], offset: 1 });
    expect(blockMenuFacts(editor, key).charBefore).toBe('e');
    expect(opensBlockMenu(blockMenuFacts(editor, key))).toBe(false);
    editor.tf.select({ anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 3 } });
    expect(blockMenuFacts(editor, key)).toMatchObject({ collapsed: false, charBefore: '' });
    expect(opensBlockMenu(blockMenuFacts(editor, key))).toBe(false);
  });

  it('[ui:blocks-trigger] reads the editor facts: code block, inline code and right after a mention', () => {
    const key = { key: '/', ctrlKey: false, metaKey: false, altKey: false };
    const inCodeBlock = editorWith([{ type: 'code_block', children: [{ type: 'code_line', children: [{ text: '' }] }] }], [0, 0, 0], 0);
    expect(blockMenuFacts(inCodeBlock, key).inCode).toBe(true);
    expect(opensBlockMenu(blockMenuFacts(inCodeBlock, key))).toBe(false);

    const inlineCode = editorWith([{ type: 'p', children: [{ text: 'a ' }, { text: 'x', code: true }, { text: '' }] }], [0, 1], 1);
    expect(blockMenuFacts(inlineCode, key).inCode).toBe(true);
    expect(opensBlockMenu(blockMenuFacts(inlineCode, key))).toBe(false);

    const afterMention = editorWith(
      [{ type: 'p', children: [{ text: '' }, { type: 'mention', value: 'TASK-1', children: [{ text: '' }] }, { text: '' }] }],
      [0, 2],
      0,
    );
    expect(opensBlockMenu(blockMenuFacts(afterMention, key))).toBe(false);
  });
});

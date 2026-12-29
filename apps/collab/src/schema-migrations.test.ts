import { DOC_EDITOR_SCHEMA_VERSION } from '@physalis/contracts';
import { ElementApi, type Descendant, type TElement, type Value } from 'platejs';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { blockIdsInOrder, withoutBlockIds } from '../test-kit/blocks.ts';
import { rawDoc, V1_BLOCKS } from '../test-kit/v1-docs.ts';
import { blockIdProblems, blockIdsOf, repairBlockIds, withUniqueBlockIds } from './block-ids.ts';
import { appendBlocks, appendValue, markdownToValue, readValue, stateFromMarkdown, valueToMarkdown } from './projections.ts';
import {
  assertMigrationRegistry,
  SCHEMA_MIGRATION_ORIGIN,
  SCHEMA_MIGRATIONS,
  SchemaTooNewError,
  upgradeDocument,
  type SchemaMigration,
} from './schema-migrations.ts';

function updatesDuring(doc: Y.Doc, run: () => void): unknown[] {
  const origins: unknown[] = [];
  const listener = (_update: Uint8Array, origin: unknown) => origins.push(origin);
  doc.on('update', listener);
  try {
    run();
  } finally {
    doc.off('update', listener);
  }
  return origins;
}

function link(first: Y.Doc, second: Y.Doc): void {
  first.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'par') Y.applyUpdate(second, update, 'par');
  });
  second.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'par') Y.applyUpdate(first, update, 'par');
  });
}

function elements(value: Value): { node: Record<string, unknown>; inline: boolean }[] {
  const found: { node: Record<string, unknown>; inline: boolean }[] = [];
  const visit = (node: Descendant): void => {
    if (!ElementApi.isElement(node)) {
      expect(node, 'text carries no id').not.toHaveProperty('id');
      return;
    }
    found.push({ node, inline: node.type === 'a' || node.type === 'mention' });
    node.children.forEach(visit);
  };
  value.forEach(visit);
  return found;
}

function insertsOf(text: Y.XmlText): unknown[] {
  const delta: unknown = text.toDelta();
  return Array.isArray(delta) ? delta.map((op: unknown) => (typeof op === 'object' && op !== null && 'insert' in op ? op.insert : null)) : [];
}

const p = (text: string, id?: string): TElement => ({ type: 'p', ...(id === undefined ? {} : { id }), children: [{ text }] });

describe('[collab:schema-migrations] the docs schema migration registry', () => {
  it('[collab:schema-migrations] the registry is contiguous from 2 up to the current version; a gap, a repetition and a version beyond the current one are refused', () => {
    expect(SCHEMA_MIGRATIONS.map((migration) => migration.to)).toEqual([2]);
    expect(SCHEMA_MIGRATIONS.at(-1)?.to).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(SCHEMA_MIGRATIONS[0]?.describe).toBe('id on every block');
    expect(() => {
      assertMigrationRegistry(SCHEMA_MIGRATIONS, DOC_EDITOR_SCHEMA_VERSION);
    }).not.toThrow();
    const step = (to: number): SchemaMigration => ({ to, describe: `to a ${String(to)}`, migrate: () => undefined });
    expect(() => {
      assertMigrationRegistry([step(2), step(4)], 4);
    }).toThrow('migration out of order: expected 3, got 4');
    expect(() => {
      assertMigrationRegistry([step(2), step(2)], 3);
    }).toThrow('migration out of order');
    expect(() => {
      assertMigrationRegistry([step(2), step(3)], 2);
    }).toThrow('the registry goes up to 3, but the current version is 2');
    expect(() => {
      assertMigrationRegistry([step(2)], 3);
    }).toThrow('the registry goes up to 2, but the current version is 3');
  });

  it('[collab:schema-migrations] an upgrade from 1 applies all the migrations, in order, one transaction per migration with its own origin', () => {
    const applied: number[] = [];
    const registry = [2, 3, 4].map((to): SchemaMigration => ({ to, describe: `to a ${String(to)}`, migrate: (doc) => {
      applied.push(to);
      doc.getMap('marks').set(String(to), true);
    } }));
    const doc = new Y.Doc();
    const origins = updatesDuring(doc, () => {
      expect(upgradeDocument(doc, 1, registry)).toEqual({ from: 1, to: 4, changed: true });
    });
    expect(applied).toEqual([2, 3, 4]);
    expect(origins).toEqual([SCHEMA_MIGRATION_ORIGIN, SCHEMA_MIGRATION_ORIGIN, SCHEMA_MIGRATION_ORIGIN]);

    applied.length = 0;
    expect(upgradeDocument(new Y.Doc(), 2, registry)).toEqual({ from: 2, to: 4, changed: true });
    expect(applied).toEqual([3, 4]);

    const real = rawDoc();
    expect(upgradeDocument(real, 1)).toEqual({ from: 1, to: DOC_EDITOR_SCHEMA_VERSION, changed: true });
    expect(blockIdProblems(readValue(real))).toEqual([]);
  });

  it('[collab:schema-migrations] from the current version nothing changes and no Yjs update is emitted', () => {
    const doc = rawDoc();
    upgradeDocument(doc, 1);
    const before = Y.encodeStateAsUpdate(doc);
    const origins = updatesDuring(doc, () => {
      expect(upgradeDocument(doc, DOC_EDITOR_SCHEMA_VERSION)).toEqual({ from: DOC_EDITOR_SCHEMA_VERSION, to: DOC_EDITOR_SCHEMA_VERSION, changed: false });
      expect(upgradeDocument(doc, 1)).toEqual({ from: 1, to: DOC_EDITOR_SCHEMA_VERSION, changed: false });
    });
    expect(origins).toEqual([]);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it('[collab:schema-migrations] from a version greater than the current one, it throws', () => {
    expect(() => upgradeDocument(rawDoc(), DOC_EDITOR_SCHEMA_VERSION + 1)).toThrow(SchemaTooNewError);
    expect(() => upgradeDocument(rawDoc(), DOC_EDITOR_SCHEMA_VERSION + 1)).toThrow('the doc was written in a schema version newer than the one this collab supports');
  });

  it('[collab:schema-migrations] each migration run twice gives the same state, and the second run emits no update', () => {
    for (const migration of SCHEMA_MIGRATIONS) {
      const doc = rawDoc();
      migration.migrate(doc);
      const once = Y.encodeStateAsUpdate(doc);
      const origins = updatesDuring(doc, () => {
        migration.migrate(doc);
      });
      expect(origins, migration.describe).toEqual([]);
      expect(Y.encodeStateAsUpdate(doc), migration.describe).toEqual(once);
    }
  });
});

describe('[collab:id-on-every-block] migration 2 gives an id to every block', () => {
  it('[collab:id-on-every-block] every non-inline element gets an id, unique in the doc; no inline node or text gets one', () => {
    const doc = rawDoc();
    expect(blockIdProblems(readValue(doc)).every((problem) => problem.kind === 'missing')).toBe(true);
    expect(blockIdProblems(readValue(doc))).toHaveLength(elements(V1_BLOCKS).filter((entry) => !entry.inline).length);

    upgradeDocument(doc, 1);
    const value = readValue(doc);
    const found = elements(value);
    expect(found.filter((entry) => entry.inline).map((entry) => entry.node['type'])).toEqual(['a', 'mention']);
    for (const { node, inline } of found) {
      if (inline) expect(node, `inline ${String(node['type'])}`).not.toHaveProperty('id');
      else expect(typeof node['id'], `block ${String(node['type'])}`).toBe('string');
    }
    expect(found.filter((entry) => !entry.inline).map((entry) => entry.node['type'])).toEqual(
      expect.arrayContaining(['blockquote', 'code_block', 'code_line', 'table', 'tr', 'th', 'td']),
    );
    expect(blockIdProblems(value)).toEqual([]);
    expect(new Set(blockIdsInOrder(value)).size).toBe(blockIdsInOrder(value).length);
    expect(withoutBlockIds(value)).toEqual(V1_BLOCKS);
  });

  it('[collab:id-on-every-block] an existing id is kept; for a repeated id the first one keeps it and the other gets a new one', () => {
    const doc = rawDoc([p('one', 'stays'), p('two', 'dup'), p('three', 'dup'), { type: 'blockquote', id: 'dup', children: [p('four', 'stays')] }, p('five')]);
    expect(blockIdProblems(readValue(doc))).toEqual([
      { path: [2], kind: 'duplicated' },
      { path: [3], kind: 'duplicated' },
      { path: [3, 0], kind: 'duplicated' },
      { path: [4], kind: 'missing' },
    ]);
    upgradeDocument(doc, 1);
    const ids = blockIdsInOrder(readValue(doc));
    expect(ids.slice(0, 2)).toEqual(['stays', 'dup']);
    expect(ids.slice(2)).not.toContain('stays');
    expect(ids.slice(2)).not.toContain('dup');
    expect(new Set(ids).size).toBe(6);
  });

  it('[collab:id-on-every-block] an id that is not a non-empty text counts as missing; a generator that repeats is drawn again', () => {
    expect(blockIdProblems([{ type: 'p', id: '', children: [{ text: '' }] }, { type: 'p', id: 7, children: [{ text: '' }] }])).toEqual([
      { path: [0], kind: 'missing' },
      { path: [1], kind: 'missing' },
    ]);
    const doc = rawDoc([p('one', 'x'), p('two'), p('three')]);
    const sequence = ['x', 'y', 'y', 'z'];
    expect(repairBlockIds(doc, null, () => sequence.shift() ?? 'end')).toBe(true);
    expect(blockIdsInOrder(readValue(doc))).toEqual(['x', 'y', 'z']);
    expect(repairBlockIds(doc)).toBe(false);
  });

  it('[collab:id-on-every-block] the Markdown comes out identical, byte for byte', () => {
    const doc = rawDoc();
    const before = valueToMarkdown(readValue(doc));
    upgradeDocument(doc, 1);
    expect(valueToMarkdown(readValue(doc))).toBe(before);
  });

  it('[collab:id-on-every-block] only touches the attributes: each block keeps the same Y.XmlText in place (the tab cursor and undo stay)', () => {
    const doc = rawDoc();
    const root = doc.get('content', Y.XmlText);
    const blocksBefore = insertsOf(root);
    const position = Y.createRelativePositionFromTypeIndex(root, 3);
    upgradeDocument(doc, 1);
    const blocksAfter = insertsOf(root);
    expect(blocksAfter).toHaveLength(blocksBefore.length);
    blocksAfter.forEach((block, index) => {
      expect(block).toBeInstanceOf(Y.XmlText);
      expect(block).toBe(blocksBefore[index]);
    });
    expect(Y.createAbsolutePositionFromRelativePosition(position, doc)?.index).toBe(3);
  });

  it('[collab:id-on-every-block] with another tab linked (two Y.Docs exchanging updates), both converge to the same ids, also when both upgrade at the same time', () => {
    const first = rawDoc();
    const second = new Y.Doc();
    Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
    link(first, second);
    upgradeDocument(first, 1);
    expect(readValue(second)).toEqual(readValue(first));
    expect(blockIdProblems(readValue(second))).toEqual([]);

    const left = rawDoc();
    const right = new Y.Doc();
    Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    upgradeDocument(left, 1);
    upgradeDocument(right, 1);
    expect(blockIdsInOrder(readValue(left))).not.toEqual(blockIdsInOrder(readValue(right)));
    link(left, right);
    Y.applyUpdate(right, Y.encodeStateAsUpdate(left));
    Y.applyUpdate(left, Y.encodeStateAsUpdate(right));
    expect(readValue(right)).toEqual(readValue(left));
    expect(blockIdProblems(readValue(left))).toEqual([]);
  });
});

describe('[collab:markdown-ids] the blocks that come from Markdown come out with an id', () => {
  const FULL = '# Title\n\nText with [link](https://example.test).\n\n* one\n* two\n\n> quote\n\n```ts\nconst a = 1;\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n';

  it('[collab:markdown-ids] the materialization comes out with an id on every block, and the link stays without one', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, stateFromMarkdown(FULL));
    const value = readValue(doc);
    expect(blockIdProblems(value)).toEqual([]);
    expect(blockIdsInOrder(value).length).toBeGreaterThan(value.length);
    expect(JSON.stringify(value)).toContain('{"type":"a","url":"https://example.test","children":[{"text":"link"}]}');
    expect(blockIdProblems(markdownToValue(FULL))).toEqual([]);
  });

  it('[collab:markdown-ids] the append comes out with an id on every block, without repeating the ids of the blocks already in the doc', () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, stateFromMarkdown(FULL));
    const before = blockIdsInOrder(readValue(doc));
    appendValue(doc, appendBlocks('## More\n\n* three\n\n> another quote'));
    const after = readValue(doc);
    expect(blockIdProblems(after)).toEqual([]);
    expect(blockIdsInOrder(after).slice(0, before.length)).toEqual(before);

    const taken = blockIdsOf(after);
    const [first] = taken;
    const incoming: Value = [p('repeated', first), { type: 'blockquote', children: [p('no id')] }];
    const unique = withUniqueBlockIds(incoming, taken);
    expect(blockIdsInOrder(unique)).not.toContain(first);
    expect(blockIdProblems(unique)).toEqual([]);
    appendValue(doc, incoming);
    expect(blockIdProblems(readValue(doc))).toEqual([]);
  });
});

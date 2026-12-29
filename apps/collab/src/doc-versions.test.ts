import { collabDocumentName, DOC_EDITOR_SCHEMA_VERSION, DOC_MAX_BYTES, DocVersionId } from '@physalis/contracts';
import { compareFingerprints, docContentHash, planRestoreHunks, shortBlockFingerprint, type CollabDocKey, type CollabVersionContent } from '@physalis/core';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { FakeCollabStore } from '../test-kit/fake-store.ts';
import { harness } from '../test-kit/harness.ts';
import { openTab, until, type Tab } from '../test-kit/tabs.ts';
import { rawState } from '../test-kit/v1-docs.ts';
import { blockFingerprint, liveFingerprints, versionContentOf } from './doc-diff.ts';
import { appendValue, projectDocument, readValue, stateFromMarkdown } from './projections.ts';
import type { CollabServer } from './server.ts';

const servers = harness();
const tabs: Tab[] = [];

afterEach(async () => {
  for (const opened of tabs.splice(0)) opened.destroy();
  await servers.stopAll();
});

function tab(options: Parameters<typeof openTab>[0]): Tab {
  const opened = openTab(options);
  tabs.push(opened);
  return opened;
}

const paragraph = (text: string) => [{ type: 'p', children: [{ text }] }];

function contentOf(markdown: string): CollabVersionContent {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, stateFromMarkdown(markdown));
    return versionContentOf(doc);
  } finally {
    doc.destroy();
  }
}

function storedMarkdown(store: FakeCollabStore, key: CollabDocKey): string {
  const state = store.doc(key).state;
  const doc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(doc, state);
    return projectDocument(doc).markdown;
  } finally {
    doc.destroy();
  }
}

function storedBlockIds(store: FakeCollabStore, key: CollabDocKey): unknown[] {
  const state = store.doc(key).state;
  const doc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(doc, state);
    return readValue(doc).map((block) => block['id']);
  } finally {
    doc.destroy();
  }
}

const fingerprints = (content: CollabVersionContent) => content.digest.map((block) => block.fingerprint);

function liveMarkdown(server: CollabServer, key: CollabDocKey): string {
  const loaded = server.hocuspocus.documents.get(collabDocumentName(key.workspaceId, key.docItemId));
  return loaded === undefined ? '' : projectDocument(loaded).markdown;
}

describe('[collab:version-capture] what the collab sends for the history', () => {
  it('[collab:version-capture] the first load writes the baseline once, with the content and the schema; a doc with versions gets none', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('First.\n\nSecond.') });
    const operation = store.addOperation(doc, 'Third.');
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    const [baseline] = store.versionsOf(doc);
    expect(baseline).toMatchObject({ seq: 1, via: 'baseline', schemaVersion: DOC_EDITOR_SCHEMA_VERSION });
    expect(baseline?.content.projectionMd).toBe('First.\n\nSecond.\n');
    expect(baseline?.content.digest.map((block) => block.markdown)).toEqual(['First.', 'Second.']);
    expect(store.count('storeBaseline')).toBe(1);

    const other = store.addDoc({ projectionMd: 'Already has one.' });
    store.addVersion(other, contentOf('Already has one.'));
    await server.applyOperation(other, store.addOperation(other, 'More.'));
    expect(store.count('storeBaseline')).toBe(1);
  });

  it('[collab:version-capture] a failed baseline fails the load: the operation is retried, nothing is written', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const operation = store.addOperation(doc, 'Text.');
    store.failNext('storeBaseline');
    await expect(server.applyOperation(doc, operation)).rejects.toThrow();
    expect(store.count('store')).toBe(0);
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    expect(store.versionsOf(doc).map((version) => version.via)).toEqual(['baseline', 'mcp']);
  });

  it('[collab:version-capture] a doc that leaves reading between the load and the baseline is refused like a doc that is gone', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    store.storeBaseline = () => Promise.resolve('not_found');
    const operation = store.addOperation(doc, 'Text.');
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'failed', code: 'doc_not_found' });
    expect(store.count('store')).toBe(0);
  });

  it('[collab:version-capture] the typing of a tab is credited to the session person; an operation carries its before, after and the pending authors', async () => {
    const { store, server, port } = await servers.start({ debounceMs: 60_000 });
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const person = store.addSession();
    const actorId = store.sessions.get(person)?.actorId;
    const opened = tab({ port, doc, token: person });
    await opened.synced;
    appendValue(opened.document, paragraph('From the person.'));
    await until(() => {
      const loaded = server.hocuspocus.documents.values().next().value;
      return loaded !== undefined && projectDocument(loaded).markdown.includes('From the person.');
    }, "the server to have the person's text");
    const operation = store.addOperation(doc, 'From the agent.');
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });

    const written = store.stores.at(-1);
    expect(written?.authors).toEqual([]);
    expect(written?.operationContents).toHaveLength(1);
    const content = written?.operationContents[0];
    expect(content?.operationId).toBe(operation.id);
    expect(content?.authorsBefore).toEqual([actorId]);
    expect(content?.before.projectionMd).toBe('Beginning\n\nFrom the person.\n');
    expect(content?.after.projectionMd).toBe('Beginning\n\nFrom the person.\n\nFrom the agent.\n');
    expect(store.versionsOf(doc).map((version) => [version.via, version.authors])).toEqual([
      ['baseline', []],
      ['editor', [actorId]],
      ['mcp', [operation.kind === 'append' ? operation.actorId : null]],
    ]);
  });

  it('[collab:version-capture] when the write of an operation fails, its content and the pending authors go again on the retry', async () => {
    const { store, server, port } = await servers.start({ debounceMs: 60_000 });
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const person = store.addSession();
    const actorId = store.sessions.get(person)?.actorId;
    const opened = tab({ port, doc, token: person });
    await opened.synced;
    appendValue(opened.document, paragraph('From the person.'));
    await until(() => {
      const loaded = server.hocuspocus.documents.values().next().value;
      return loaded !== undefined && projectDocument(loaded).markdown.includes('From the person.');
    }, "the server to have the person's text");
    const operation = store.addOperation(doc, 'From the agent.');
    store.failNext('store');
    await expect(server.applyOperation(doc, operation)).rejects.toThrow();
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    expect(store.count('store')).toBeGreaterThanOrEqual(2);
    const sent = store.stores.filter((input) => input.operationContents.length > 0);
    expect(sent.map((input) => input.operationContents[0]?.authorsBefore)).toEqual([[actorId]]);
    expect(store.versionsOf(doc).map((version) => version.via)).toEqual(['baseline', 'editor', 'mcp']);
  });

  it('[collab:version-capture] the after of an operation is computed in its callback: typing that reaches the server before its write is the next editor version, with its author', async () => {
    const { store, server, port } = await servers.start({ debounceMs: 20 });
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const person = store.addSession();
    const actorId = store.sessions.get(person)?.actorId;
    const opened = tab({ port, doc, token: person });
    await opened.synced;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    const original = store.store.bind(store);
    store.store = async (input) => {
      entered += 1;
      if (entered === 1) await held;
      return original(input);
    };
    appendValue(opened.document, paragraph('From the person.'));
    await until(() => entered === 1, 'the save of the typing starts');
    const operation = store.addOperation(doc, 'From the agent.');
    const applying = server.applyOperation(doc, operation);
    await until(() => projectDocument(opened.document).markdown.includes('From the agent.'), 'the tab receives the operation');
    appendValue(opened.document, paragraph('Afterwards.'));
    await until(() => liveMarkdown(server, doc).includes('Afterwards.'), 'the server gets the typing made after');
    release();
    expect(await applying).toEqual({ kind: 'applied' });
    await until(() => store.versionsOf(doc).length === 4, 'the version of the typing made after');
    expect(store.versionsOf(doc).map((version) => [version.via, version.content.projectionMd, version.authors])).toEqual([
      ['baseline', 'Beginning\n', []],
      ['editor', 'Beginning\n\nFrom the person.\n', [actorId]],
      ['mcp', 'Beginning\n\nFrom the person.\n\nFrom the agent.\n', [operation.kind === 'append' ? operation.actorId : null]],
      ['editor', 'Beginning\n\nFrom the person.\n\nFrom the agent.\n\nAfterwards.\n', [actorId]],
    ]);
  });

  it('[collab:version-capture] a person typing without pause does not hold the operation back', async () => {
    const { store, server, port } = await servers.start({ debounceMs: 20 });
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const opened = tab({ port, doc, token: store.addSession() });
    await opened.synced;
    const stop = new AbortController();
    let lines = 0;
    const typist = (async () => {
      while (!stop.signal.aborted) {
        lines += 1;
        const line = `Line ${String(lines)}.`;
        appendValue(opened.document, paragraph(line));
        await until(() => liveMarkdown(server, doc).includes(line), 'the server to have the line');
      }
    })();
    await until(() => lines >= 3, 'the person types');
    const operation = store.addOperation(doc, 'From the agent.');
    const outcome = await server.applyOperation(doc, operation);
    const typedBefore = lines;
    stop.abort();
    await typist;
    expect(outcome).toEqual({ kind: 'applied' });
    expect(store.statusOf(operation.id)).toBe('applied');
    expect(lines).toBeGreaterThanOrEqual(typedBefore);
    const agent = store.versionsOf(doc).find((version) => version.via === 'mcp');
    expect(agent?.content.projectionMd).toContain('From the agent.');
    expect(agent?.content.projectionMd).toContain('Line 2.');
  });

  it('[collab:version-capture] two tabs of two people are both authors of the pending typing; the direct connection of an operation never is', async () => {
    const { store, server, port } = await servers.start({ debounceMs: 60_000 });
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const [first, second] = [store.addSession(), store.addSession()];
    const people = [store.sessions.get(first)?.actorId, store.sessions.get(second)?.actorId].sort();
    const a = tab({ port, doc, token: first });
    const b = tab({ port, doc, token: second });
    await Promise.all([a.synced, b.synced]);
    appendValue(a.document, paragraph('From A.'));
    appendValue(b.document, paragraph('From B.'));
    await until(() => liveMarkdown(server, doc).includes('From A.') && liveMarkdown(server, doc).includes('From B.'), 'the server has both typings');
    const operation = store.addOperation(doc, 'From the agent.');
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });
    const written = store.stores.at(-1);
    expect([...(written?.operationContents[0]?.authorsBefore ?? [])].sort()).toEqual(people);
    expect(written?.authors).toEqual([]);
    expect(store.versionsOf(doc).map((version) => [version.via, [...version.authors].sort()])).toEqual([
      ['baseline', []],
      ['editor', people],
      ['mcp', [operation.kind === 'append' ? operation.actorId : null]],
    ]);
  });

  it('[collab:version-capture] the schema upgrade on load and the schema sweep write with no author and make no version; the baseline comes after', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: rawState(), schemaVersion: 1, projectionMd: 'v1' });
    await server.upgradeStale();
    expect(store.count('store')).toBeGreaterThanOrEqual(1);
    for (const input of store.stores) expect([input.authors, input.operationContents, input.appliedOperationIds]).toEqual([[], [], []]);
    expect(store.doc(doc).schemaVersion).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(store.versionsOf(doc).map((version) => [version.seq, version.via, version.authors, version.schemaVersion])).toEqual([[1, 'baseline', [], DOC_EDITOR_SCHEMA_VERSION]]);
  });

  it('[collab:version-capture] an empty doc gets its baseline on the first load, after the materialize', async () => {
    const { store, port } = await servers.start();
    const doc = store.addDoc({ projectionMd: '' });
    const opened = tab({ port, doc, token: store.addSession() });
    await opened.synced;
    expect(store.count('materialize')).toBe(1);
    expect(store.versionsOf(doc)).toMatchObject([{ seq: 1, via: 'baseline' }]);
    expect(store.versionsOf(doc)[0]?.content.projectionMd.trim()).toBe('');
    expect(store.count('storeBaseline')).toBe(1);
  });

  it('[collab:version-capture] the block_digest carries the short fingerprint the diff and the restore use, block by block', async () => {
    const markdown = '# Title\n\n- item\n\n```ts\nconst x = 1;\n```\n\nText.';
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown(markdown) });
    await server.applyOperation(doc, store.addOperation(doc, 'More.'));
    const [baseline] = store.versionsOf(doc);
    const copy = new Y.Doc();
    try {
      Y.applyUpdate(copy, stateFromMarkdown(markdown));
      const expected = readValue(copy).map((block) => shortBlockFingerprint(blockFingerprint(block)));
      expect(expected).toEqual(liveFingerprints(copy));
      expect(baseline?.content.digest.map((block) => block.fingerprint)).toEqual(expected);
      expect(baseline?.content.digest.map((block) => block.markdown)).toEqual(['# Title', '* item', '```ts\nconst x = 1;\n```', 'Text.']);
    } finally {
      copy.destroy();
    }
  });
});

describe('[collab:restore-operation] the restore of a version', () => {
  it('[collab:restore-operation] the whole restore puts the version content in the doc, with its marks and in one write', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('# Title\n\nText **bold** old.\n\n- item') });
    await server.applyOperation(doc, store.addOperation(doc, 'New.'));
    const [baseline] = store.versionsOf(doc);
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'All different.' }));
    const current = store.versionsOf(doc).at(-1);
    if (baseline === undefined || current === undefined) throw new Error('missing versions');
    const restore = store.addRestoreOperation(doc, {
      versionId: baseline.id,
      baseVersionId: current.id,
      baseContentHash: docContentHash(fingerprints(current.content)),
      hunks: null,
    });
    expect(await server.applyOperation(doc, restore)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('# Title\n\nText **bold** old.\n\n* item\n');
    expect(store.statusOf(restore.id)).toBe('applied');
    expect(store.versionsOf(doc).at(-1)).toMatchObject({ via: 'restore', operationId: restore.id });
  });

  it('[collab:restore-operation] some passages: only they change, the other blocks keep their id, and typing elsewhere does not stop it', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nB.\n\nC.') });
    const version = store.addVersion(doc, contentOf('A.\n\nOld.\n\nC.'), { via: 'mcp' });
    await server.applyOperation(doc, store.addOperation(doc, 'D.'));
    const base = store.versionsOf(doc).at(-1);
    if (base === undefined) throw new Error('missing base');
    const ids = compareFingerprints('current', fingerprints(version.content), fingerprints(base.content))
      .filter((hunk) => hunk.kind === 'changed')
      .map((hunk) => hunk.id);
    const plan = planRestoreHunks(fingerprints(version.content), fingerprints(base.content), ids);
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_doc', contentMd: 'Beginning.\n\nA.\n\nB.\n\nC.\n\nD.' }));
    const idsBefore = storedBlockIds(store, doc);
    const restore = store.addRestoreOperation(doc, { versionId: version.id, baseVersionId: base.id, baseContentHash: docContentHash(fingerprints(base.content)), hunks: plan });
    expect(await server.applyOperation(doc, restore)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('Beginning.\n\nA.\n\nOld.\n\nC.\n\nD.\n');
    const idsAfter = storedBlockIds(store, doc);
    expect([idsAfter[0], idsAfter[1], idsAfter[3], idsAfter[4]]).toEqual([idsBefore[0], idsBefore[1], idsBefore[3], idsBefore[4]]);
    expect(idsAfter[2]).not.toBe(idsBefore[2]);
  });

  it('[collab:restore-operation] a passage that changed after the comparison is refused whole with changed_after, and the doc stays', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.\n\nB.\n\nC.') });
    const version = store.addVersion(doc, contentOf('A.\n\nOld.\n\nC.'), { via: 'mcp' });
    await server.applyOperation(doc, store.addOperation(doc, 'D.'));
    const base = store.versionsOf(doc).at(-1);
    if (base === undefined) throw new Error('missing base');
    const ids = compareFingerprints('current', fingerprints(version.content), fingerprints(base.content)).map((hunk) => hunk.id);
    const plan = planRestoreHunks(fingerprints(version.content), fingerprints(base.content), ids);
    await server.applyOperation(doc, store.addEditOperation(doc, { mode: 'replace_text', edits: [{ oldText: 'B.', newText: 'Another B.', replaceAll: false }] }));
    const markdown = storedMarkdown(store, doc);
    const restore = store.addRestoreOperation(doc, { versionId: version.id, baseVersionId: base.id, baseContentHash: docContentHash(fingerprints(base.content)), hunks: plan });
    expect(await server.applyOperation(doc, restore)).toEqual({ kind: 'failed', code: 'changed_after' });
    expect(storedMarkdown(store, doc)).toBe(markdown);
  });

  it('[collab:restore-operation] a version gone or from a newer schema, a restore too big and a row out of shape fail without touching the doc', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('A.') });
    await server.applyOperation(doc, store.addOperation(doc, 'B.'));
    const base = store.versionsOf(doc).at(-1);
    if (base === undefined) throw new Error('missing base');
    const hash = docContentHash(fingerprints(base.content));
    const gone = store.addRestoreOperation(doc, { versionId: DocVersionId.parse(crypto.randomUUID()), baseVersionId: base.id, baseContentHash: hash, hunks: null });
    expect(await server.applyOperation(doc, gone)).toEqual({ kind: 'failed', code: 'apply_failed' });
    const newer = store.addVersion(doc, contentOf('Future.'), { schemaVersion: DOC_EDITOR_SCHEMA_VERSION + 1 });
    const fromFuture = store.addRestoreOperation(doc, { versionId: newer.id, baseVersionId: base.id, baseContentHash: hash, hunks: null });
    expect(await server.applyOperation(doc, fromFuture)).toEqual({ kind: 'failed', code: 'apply_failed' });
    const huge = store.addVersion(doc, contentOf('x'.repeat(DOC_MAX_BYTES + 1)));
    const tooBig = store.addRestoreOperation(doc, { versionId: huge.id, baseVersionId: base.id, baseContentHash: hash, hunks: null });
    expect(await server.applyOperation(doc, tooBig)).toEqual({ kind: 'failed', code: 'too_big' });
    const hugePlan = planRestoreHunks(fingerprints(huge.content), fingerprints(base.content), compareFingerprints('current', fingerprints(huge.content), fingerprints(base.content)).map((hunk) => hunk.id));
    const tooBigPassage = store.addRestoreOperation(doc, { versionId: huge.id, baseVersionId: base.id, baseContentHash: hash, hunks: hugePlan });
    expect(await server.applyOperation(doc, tooBigPassage)).toEqual({ kind: 'failed', code: 'too_big' });
    expect(await server.applyOperation(doc, store.addUnsupportedOperation(doc))).toEqual({ kind: 'failed', code: 'apply_failed' });
    expect(storedMarkdown(store, doc)).toBe('A.\n\nB.\n');
  });

  it('[collab:restore-operation] a version written in an older schema goes up before it enters: its blocks get an id', async () => {
    const { store, server } = await servers.start();
    const doc = store.addDoc({ state: stateFromMarkdown('Current.') });
    await server.applyOperation(doc, store.addOperation(doc, 'More.'));
    const base = store.versionsOf(doc).at(-1);
    if (base === undefined) throw new Error('missing base');
    const old = contentOf('Old one.\n\nOld two.');
    const withoutIds = { ...old, blocks: old.blocks.map((block) => (typeof block === 'object' && block !== null ? Object.fromEntries(Object.entries(block).filter(([name]) => name !== 'id')) : block)) };
    const version = store.addVersion(doc, withoutIds, { schemaVersion: 1 });
    const restore = store.addRestoreOperation(doc, { versionId: version.id, baseVersionId: base.id, baseContentHash: docContentHash(fingerprints(base.content)), hunks: null });
    expect(await server.applyOperation(doc, restore)).toEqual({ kind: 'applied' });
    expect(storedMarkdown(store, doc)).toBe('Old one.\n\nOld two.\n');
    const ids = storedBlockIds(store, doc);
    expect(ids.every((id) => typeof id === 'string' && id !== '')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

import { createHash } from 'node:crypto';
import { CHUNK_TEXT_MAX, CHUNKS_PER_ITEM_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  chunkDoc,
  chunkFile,
  chunkItem,
  chunkTask,
  docSections,
  embeddingSpaceKey,
  fileHeader,
  fileInputsHash,
  inputsHash,
  normalizeChunkText,
  pickEmbeddingSpace,
  PREPARATION_VERSION,
  splitByParagraph,
  type DocChunkSource,
  type EmbeddingSpaceIdentity,
  type FileChunkSource,
  type TaskChunkSource,
} from './chunking.ts';
import type { ExtractedSection, ExtractionResult } from './extract-types.ts';

const TASK: TaskChunkSource = {
  kind: 'task',
  ref: 'TASK-12',
  title: 'Review contract',
  path: ['Work', 'Clients', 'Pending'],
  descriptionMd: 'Read the clauses.\r\n\r\n\r\n\r\nCheck deadlines.',
  comments: [
    { id: 'c1', bodyMd: 'First comment', deleted: false },
    { id: 'c2', bodyMd: 'Deleted', deleted: true },
    { id: 'c3', bodyMd: 'x'.repeat(601), deleted: false },
    { id: 'c4', bodyMd: '   ', deleted: false },
    { id: 'c5', bodyMd: 'Second brief', deleted: false },
  ],
  metadata: {
    status: 'To do',
    statusGroup: 'open',
    priority: 'high',
    listId: 'l1',
    spaceId: 's1',
    dueDate: '2026-11-20',
    dueAt: null,
    assigneeActorId: 'a1',
  },
};

const DOC: DocChunkSource = {
  kind: 'doc',
  ref: 'DOC-3',
  title: 'Project X',
  projectionMd: '',
  serializerVersion: 1,
  spaceId: 's1',
};

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const paragraph = (letter: string, size: number): string => letter.repeat(size);

describe('[core:chunk-task-rules] chunks of a task', () => {
  it('[core:chunk-task-rules] title, description and short comments in one chunk; long one apart; deleted and empty ones left out', () => {
    const chunks = chunkTask(TASK);
    expect(chunks).toHaveLength(2);
    const header = 'Task TASK-12 · Work › Clients › Pending · Review contract';
    expect(chunks[0]?.text).toBe(`${header}\n\nReview contract\n\nRead the clauses.\n\nCheck deadlines.\n\nComments:\n\nFirst comment\n\nSecond brief`);
    expect(chunks[0]?.text).not.toContain('Deleted');
    expect(chunks[1]?.text).toBe(`${header}\n\nComment:\n\n${'x'.repeat(601)}`);
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1]);
    expect(chunks[0]?.metadata).toEqual({ kind: 'task', ref: 'TASK-12', ...TASK.metadata, preparation: PREPARATION_VERSION });
    expect(chunks[1]?.metadata).toEqual({ ...chunks[0]?.metadata, commentId: 'c3' });
    expect(chunks[0]?.embeddedTextHash).toBe(sha(chunks[0]?.text ?? ''));
    expect(chunks[0]?.tokenCount).toBe(Math.ceil(Array.from(chunks[0]?.text ?? '').length / 3));
  });

  it('[core:chunk-task-rules] description above 3000 splits by paragraph; no path, no description and no comment', () => {
    const description = [paragraph('a', 2000), paragraph('b', 2000), paragraph('c', 7000)].join('\n\n');
    const chunks = chunkTask({ ...TASK, descriptionMd: description, comments: [] });
    expect(chunks.map((c) => c.text.split('\n\n').at(-1)?.length)).toEqual([2000, 2000, 3000, 3000, 1000]);
    expect(chunks[0]?.text).toContain(`Review contract\n\n${'a'.repeat(2000)}`);

    const bare = chunkTask({ ...TASK, path: [], descriptionMd: null, comments: [] });
    expect(bare).toHaveLength(1);
    expect(bare[0]?.text).toBe('Task TASK-12 · Review contract\n\nReview contract');
    expect(chunkTask({ ...TASK, descriptionMd: '  \n ', comments: [] })[0]?.text).toBe(bare[0]?.text.replace('Task TASK-12 · ', 'Task TASK-12 · Work › Clients › Pending · '));
  });

  it('[core:chunk-task-rules] the text respects the database cap and the item, the chunk cap', () => {
    const huge = chunkTask({ ...TASK, title: '😀'.repeat(CHUNK_TEXT_MAX), comments: [] });
    expect(Array.from(huge[0]?.text ?? '')).toHaveLength(CHUNK_TEXT_MAX);
    expect(huge[0]?.tokenCount).toBe(CHUNK_TEXT_MAX / 3);
    const many = Array.from({ length: CHUNKS_PER_ITEM_MAX + 5 }, (_, i) => ({ id: `c${String(i)}`, bodyMd: `${String(i)} ${'y'.repeat(700)}`, deleted: false }));
    expect(chunkTask({ ...TASK, comments: many })).toHaveLength(CHUNKS_PER_ITEM_MAX);
  });
  it('[core:chunk-task-rules] a long comment splits by paragraph and no body goes over 3000 characters', () => {
    const longComment = [paragraph('p', 2500), paragraph('q', 2500), paragraph('r', 7000)].join('\n\n');
    const chunks = chunkTask({ ...TASK, descriptionMd: null, comments: [{ id: 'g', bodyMd: longComment, deleted: false }] });
    expect(chunks.slice(1).map((c) => c.text.split('\n\n').at(-1)?.length)).toEqual([2500, 2500, 3000, 3000, 1000]);
    expect(chunks.slice(1).every((c) => c.text.includes('\n\nComment:\n\n') && c.metadata['commentId'] === 'g')).toBe(true);
    const header = 'Task TASK-12 · Work › Clients › Pending · Review contract\n\n';
    const emoji = chunkTask({ ...TASK, comments: [{ id: 'e', bodyMd: '😀'.repeat(CHUNK_TEXT_MAX + 10), deleted: false }] });
    expect(emoji).toHaveLength(1 + Math.ceil((CHUNK_TEXT_MAX + 10) / 3000));
    expect(emoji.every((c) => Array.from(c.text).length - Array.from(header).length <= 3000 + 'Comment:\n\n'.length)).toBe(true);
  });

  it('[core:chunk-task-rules] short comments that do not fit in the first chunk go on in chunks of up to 3000', () => {
    const shorts = Array.from({ length: 12 }, (_, i) => ({ id: `s${String(i)}`, bodyMd: `${String(i).padStart(2, '0')} ${'z'.repeat(497)}`, deleted: false }));
    const chunks = chunkTask({ ...TASK, descriptionMd: paragraph('d', 1500), comments: shorts });
    const bodies = chunks.map((c) => c.text.slice('Task TASK-12 · Work › Clients › Pending · Review contract\n\n'.length));
    expect(bodies.every((body) => Array.from(body).length <= 3000)).toBe(true);
    expect(bodies[0]?.startsWith(`Review contract\n\n${'d'.repeat(1500)}\n\nComments:\n\n00 `)).toBe(true);
    expect(bodies.slice(1).every((body) => body.startsWith('Comments:\n\n'))).toBe(true);
    const order = bodies.flatMap((body) => [...body.matchAll(/(\d\d) z/g)].map((match) => match[1]));
    expect(order).toEqual(shorts.map((_, i) => String(i).padStart(2, '0')));
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c) => c.metadata['commentId'] === undefined)).toBe(true);
    const full = chunkTask({ ...TASK, descriptionMd: paragraph('d', 3000), comments: [shorts[0] ?? { id: 'x', bodyMd: 'x', deleted: false }] });
    expect(full).toHaveLength(2);
    expect(full[0]?.text.endsWith(`Review contract\n\n${'d'.repeat(3000)}`)).toBe(true);
    expect(full[1]?.text.endsWith(`\n\nComments:\n\n${shorts[0]?.bodyMd ?? ''}`)).toBe(true);
  });
});

describe('[core:chunk-doc-rules] chunks of a doc', () => {
  it('[core:chunk-doc-rules] splits by heading level 1 to 3, with the heading path in the header and in the metadata', () => {
    const projectionMd = [
      `Introduction ${paragraph('i', 250)}`,
      `# Architecture\n\n${paragraph('a', 250)}`,
      `## Database ##\n\n${paragraph('b', 250)}`,
      `#### Detail is not split\n\n${paragraph('d', 10)}`,
      `### Indexes\n\n${paragraph('x', 250)}`,
      `# Another\n\n${paragraph('o', 250)}`,
      `### Jump\n\n${paragraph('p', 250)}`,
    ].join('\n\n');
    const chunks = chunkDoc({ ...DOC, projectionMd });
    expect(chunks.map((c) => c.metadata['headings'])).toEqual([[], ['Architecture'], ['Architecture', 'Database'], ['Architecture', 'Database', 'Indexes'], ['Another'], ['Another', 'Jump']]);
    expect(chunks[2]?.text.startsWith('Doc DOC-3 · Project X › Architecture › Database\n\n## Database ##')).toBe(true);
    expect(chunks[2]?.text).toContain('#### Detail is not split');
    expect(chunks[0]?.text.startsWith('Doc DOC-3 · Project X\n\nIntroduction')).toBe(true);
    expect(chunks[0]?.metadata).toEqual({ kind: 'doc', ref: 'DOC-3', headings: [], spaceId: 's1', preparation: PREPARATION_VERSION });
  });

  it('[core:chunk-doc-rules] a small section merges with the next one; the last small one stays alone; the large one splits by paragraph', () => {
    const projectionMd = [
      '# Short\n\nLittle text.',
      `# Long\n\n${paragraph('l', 2000)}\n\n${paragraph('m', 2000)}`,
      '# End\n\nShort.',
    ].join('\n\n');
    const chunks = chunkDoc({ ...DOC, projectionMd });
    expect(chunks.map((c) => c.metadata['headings'])).toEqual([['Short'], ['Long'], ['End']]);
    expect(chunks[1]?.text.startsWith('Doc DOC-3 · Project X › Long\n\n')).toBe(true);
    expect(chunks[0]?.text).toContain('Little text.\n\n# Long');
    expect(chunks[0]?.text.endsWith('l'.repeat(2000))).toBe(true);
    expect(chunks[1]?.text.endsWith('m'.repeat(2000))).toBe(true);
    expect(chunks[2]?.text).toBe('Doc DOC-3 · Project X › End\n\n# End\n\nShort.');
  });

  it('[core:chunk-doc-rules] a heading inside a code block does not split; an empty doc becomes one title chunk; chunk cap', () => {
    const projectionMd = `# A\n\n\`\`\`md\n# not a heading\n~~~\n## nor this\n\`\`\`\n\n${paragraph('a', 250)}\n\n# B\n\n${paragraph('b', 250)}`;
    expect(docSections(projectionMd).map((s) => s.headings)).toEqual([['A'], ['B']]);
    expect(chunkDoc({ ...DOC, projectionMd: ' \n\n ' }).map((c) => c.text)).toEqual(['Doc DOC-3 · Project X\n\nProject X']);
    expect(chunkDoc({ ...DOC, title: ' ', projectionMd: '' }).map((c) => c.text)).toEqual(['Doc DOC-3 · ']);
    const many = Array.from({ length: CHUNKS_PER_ITEM_MAX + 3 }, (_, i) => `# S${String(i)}\n\n${paragraph('s', 250)}`).join('\n\n');
    expect(chunkDoc({ ...DOC, projectionMd: many })).toHaveLength(CHUNKS_PER_ITEM_MAX);
  });

  it('[core:chunk-doc-rules] chunkItem picks by type', () => {
    expect(chunkItem(DOC)).toEqual(chunkDoc(DOC));
    expect(chunkItem(TASK)).toEqual(chunkTask(TASK));
  });
});

describe('[core:chunk-stable-hash] stable chunks and hashes', () => {
  const sections = [`# One\n\n${paragraph('u', 300)}`, `# Two\n\n${paragraph('d', 300)}`, `# Three\n\n${paragraph('t', 300)}`];

  it('[core:chunk-stable-hash] the same input gives the same chunks and hashes; normalization changes nothing', () => {
    const doc = { ...DOC, projectionMd: sections.join('\n\n') };
    expect(chunkDoc(doc)).toEqual(chunkDoc({ ...doc }));
    const crlf = { ...doc, projectionMd: sections.join('\r\n\r\n\r\n   \r\n') };
    expect(chunkDoc(crlf).map((c) => c.embeddedTextHash)).toEqual(chunkDoc(doc).map((c) => c.embeddedTextHash));
    expect(normalizeChunkText('é\r\n\n\n\nend  ')).toBe('é\n\nend');
  });

  it('[core:chunk-stable-hash] editing one section changes only its hash', () => {
    const before = chunkDoc({ ...DOC, projectionMd: sections.join('\n\n') }).map((c) => c.embeddedTextHash);
    const edited = [sections[0], `${sections[1] ?? ''} more`, sections[2]].join('\n\n');
    const after = chunkDoc({ ...DOC, projectionMd: edited }).map((c) => c.embeddedTextHash);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[2]).toBe(before[2]);
  });

  it('[core:chunk-stable-hash] the header goes into the hash', () => {
    const doc = { ...DOC, projectionMd: sections.join('\n\n') };
    const renamed = chunkDoc({ ...doc, title: 'Project Y' }).map((c) => c.embeddedTextHash);
    expect(renamed.every((hash, i) => hash !== chunkDoc(doc)[i]?.embeddedTextHash)).toBe(true);
    expect(chunkTask({ ...TASK, ref: 'TASK-13' })[0]?.embeddedTextHash).not.toBe(chunkTask(TASK)[0]?.embeddedTextHash);
  });

  it('[core:chunk-stable-hash] paragraph split: pieces fit the cap and empty text does not become a piece', () => {
    expect(splitByParagraph('', 10)).toEqual([]);
    expect(splitByParagraph('aaaa\n\nbbbb\n\nccccccccccccc', 10)).toEqual(['aaaa\n\nbbbb', 'cccccccccc', 'ccc']);
  });
});

describe('[core:input-hash] entry hash', () => {
  const base = inputsHash(TASK);

  it('[core:input-hash] changes with a new, edited or deleted comment, title, description and status', () => {
    const variants: TaskChunkSource[] = [
      { ...TASK, comments: [...TASK.comments, { id: 'c9', bodyMd: 'new', deleted: false }] },
      { ...TASK, comments: TASK.comments.map((c) => (c.id === 'c1' ? { ...c, bodyMd: 'edited' } : c)) },
      { ...TASK, comments: TASK.comments.map((c) => (c.id === 'c1' ? { ...c, deleted: true } : c)) },
      { ...TASK, title: 'Another title' },
      { ...TASK, descriptionMd: 'another' },
      { ...TASK, metadata: { ...TASK.metadata, status: 'Done' } },
    ];
    for (const variant of variants) expect(inputsHash(variant)).not.toBe(base);
    expect(inputsHash({ ...TASK, comments: TASK.comments.map((c) => (c.id === 'c2' ? { ...c, bodyMd: 'changed, already deleted' } : c)) })).toBe(base);
  });

  it('[core:input-hash] changes with the serializer_version and the doc projection', () => {
    expect(inputsHash({ ...DOC, serializerVersion: 2 })).not.toBe(inputsHash(DOC));
    expect(inputsHash({ ...DOC, projectionMd: 'text' })).not.toBe(inputsHash(DOC));
    expect(inputsHash(DOC)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[core:input-hash] does not change with key order nor with the embedding space', () => {
    const reordered: TaskChunkSource = {
      metadata: {
        assigneeActorId: 'a1',
        dueAt: null,
        dueDate: '2026-11-20',
        spaceId: 's1',
        listId: 'l1',
        priority: 'high',
        statusGroup: 'open',
        status: 'To do',
      },
      comments: TASK.comments,
      descriptionMd: TASK.descriptionMd,
      path: TASK.path,
      title: TASK.title,
      ref: TASK.ref,
      kind: 'task',
    };
    expect(inputsHash(reordered)).toBe(base);
    const cloud = pickEmbeddingSpace('allowed', { cloud: 'cloud', local: 'local' });
    const local = pickEmbeddingSpace('local_only', { cloud: 'cloud', local: 'local' });
    expect(cloud).not.toBe(local);
    expect(inputsHash(TASK)).toBe(base);
  });
});

describe('[core:policy-target-space] target space by policy', () => {
  it('[core:policy-target-space] allowed prefers the cloud and falls back to local or none', () => {
    expect(pickEmbeddingSpace('allowed', { cloud: 'cloud', local: 'local' })).toBe('cloud');
    expect(pickEmbeddingSpace('allowed', { cloud: null, local: 'local' })).toBe('local');
    expect(pickEmbeddingSpace('allowed', { cloud: null, local: null })).toBeNull();
  });

  it('[core:policy-target-space] local_only never returns the cloud', () => {
    expect(pickEmbeddingSpace('local_only', { cloud: 'cloud', local: 'local' })).toBe('local');
    expect(pickEmbeddingSpace('local_only', { cloud: 'cloud', local: null })).toBeNull();
  });

  it('[core:policy-target-space] the identity key does not depend on key order', () => {
    const a: EmbeddingSpaceIdentity = { provider: 'fake', model: 'm', dimension: 64, preparationVersion: 1, metric: 'cosine' };
    const b: EmbeddingSpaceIdentity = { metric: 'cosine', preparationVersion: 1, dimension: 64, model: 'm', provider: 'fake' };
    expect(embeddingSpaceKey(a)).toBe(embeddingSpaceKey(b));
    expect(embeddingSpaceKey({ ...a, dimension: 65 })).not.toBe(embeddingSpaceKey(a));
  });
});

const FILE_SHA = 'ab'.repeat(32);

function fileSource(sections: readonly Partial<ExtractedSection>[], overrides: Partial<ExtractionResult> = {}, name = 'contract.pdf'): FileChunkSource {
  return {
    kind: 'file',
    ref: 'FILE-3',
    name,
    mimeType: 'application/pdf',
    sha256: FILE_SHA,
    result: {
      outcome: 'text',
      sections: sections.map((section) => ({ headings: [], body: '', page: null, ...section })),
      truncated: false,
      pageCount: null,
      ...overrides,
    },
  };
}

describe('[core:chunk-file-rules] chunks of a file', () => {
  it('[core:chunk-file-rules] the header carries the name, the page and the heading; the metadata carries type, extraction and page', () => {
    const chunks = chunkFile(
      fileSource([
        { headings: ['Page 1'], body: paragraph('a', 300), page: 1 },
        { headings: ['Page 2'], body: paragraph('b', 300), page: 2 },
        { headings: ['Clauses', 'Due date'], body: `## Due date\n\n${paragraph('c', 300)}`, page: null },
      ]),
    );
    expect(chunks.map((c) => c.text.split('\n\n')[0])).toEqual([
      'File FILE-3 · contract.pdf › Page 1',
      'File FILE-3 · contract.pdf › Page 2',
      'File FILE-3 · contract.pdf › Clauses › Due date',
    ]);
    expect(chunks[0]?.metadata).toEqual({ kind: 'file', ref: 'FILE-3', mimeType: 'application/pdf', extraction: 'text', preparation: PREPARATION_VERSION, page: 1 });
    expect(chunks[2]?.metadata).toEqual({ kind: 'file', ref: 'FILE-3', mimeType: 'application/pdf', extraction: 'text', preparation: PREPARATION_VERSION });
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1, 2]);
    expect(chunks[0]?.embeddedTextHash).toBe(sha(chunks[0]?.text ?? ''));
    expect(fileHeader({ ref: 'FILE-9', name: '  note.txt ' }, ['Page 4'])).toBe('File FILE-9 · note.txt › Page 4');
  });

  it('[core:chunk-file-rules] a short page merges with the next one and takes the page where the chunk starts; a long one splits by paragraph', () => {
    const chunks = chunkFile(
      fileSource([
        { headings: ['Page 1'], body: 'Cover.', page: 1 },
        { headings: ['Page 2'], body: `${paragraph('p', 2000)}\n\n${paragraph('q', 2000)}\n\n${paragraph('r', 500)}`, page: 2 },
        { headings: ['Page 3'], body: 'End.', page: 3 },
      ]),
    );
    expect(chunks.map((c) => c.metadata['page'])).toEqual([1, 2, 2, 3]);
    expect(chunks[0]?.text).toBe(`File FILE-3 · contract.pdf › Page 1\n\nCover.\n\n${paragraph('p', 2000)}`);
    expect(chunks[1]?.text).toBe(`File FILE-3 · contract.pdf › Page 2\n\n${paragraph('q', 2000)}`);
    expect(chunks[2]?.text).toBe(`File FILE-3 · contract.pdf › Page 2\n\n${paragraph('r', 500)}`);
    expect(chunks[3]?.text).toBe('File FILE-3 · contract.pdf › Page 3\n\nEnd.');
  });

  it('[core:chunk-file-rules] no body goes over 3000 characters and the chunk cap applies', () => {
    const huge = chunkFile(fileSource([{ headings: ['Page 1'], body: paragraph('x', 20000), page: 1 }]));
    expect(huge.length).toBeGreaterThan(1);
    for (const piece of huge) expect(piece.text.split('\n\n').slice(1).join('\n\n').length).toBeLessThanOrEqual(3000);
    const many = Array.from({ length: CHUNKS_PER_ITEM_MAX + 5 }, (_, index) => ({ headings: [`Page ${String(index + 1)}`], body: paragraph('s', 250), page: index + 1 }));
    const capped = chunkFile(fileSource(many));
    expect(capped).toHaveLength(CHUNKS_PER_ITEM_MAX);
    expect(capped.at(-1)?.metadata['page']).toBe(CHUNKS_PER_ITEM_MAX);
    for (const piece of capped) expect(piece.text.length).toBeLessThanOrEqual(CHUNK_TEXT_MAX);
  });

  it('[core:chunk-file-rules] truncated text marks truncated in every chunk; the text is normalized', () => {
    const chunks = chunkFile(fileSource([{ headings: [], body: `${paragraph('t', 300)}\r\n\r\n\r\n\r\n${paragraph('u', 300)}   `, page: null }], { truncated: true }));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.metadata).toEqual({ kind: 'file', ref: 'FILE-3', mimeType: 'application/pdf', extraction: 'text', preparation: PREPARATION_VERSION, truncated: true });
    expect(chunks[0]?.text).toBe(`File FILE-3 · contract.pdf\n\n${paragraph('t', 300)}\n\n${paragraph('u', 300)}`);
  });

  it('[core:chunk-file-rules] a file with no text becomes one chunk with only the name, with the outcome in the metadata', () => {
    for (const outcome of ['empty', 'unsupported', 'too_large', 'failed'] as const) {
      const chunks = chunkFile(fileSource([], { outcome }, 'photo.png'));
      expect(chunks).toHaveLength(1);
      expect(chunks[0]?.text).toBe('File FILE-3 · photo.png');
      expect(chunks[0]?.metadata).toEqual({ kind: 'file', ref: 'FILE-3', mimeType: 'application/pdf', extraction: outcome, preparation: PREPARATION_VERSION });
    }
    expect(chunkFile(fileSource([{ headings: [], body: ' \n ', page: null }])).map((c) => c.text)).toEqual(['File FILE-3 · contract.pdf']);
  });
});

describe('[core:chunk-file-hash] entry hash of a file', () => {
  const base = fileSource([{ headings: [], body: 'text', page: null }]);

  it('[core:chunk-file-hash] changes with the sha256, the name, the type, the ref and the preparation, and does not change with the extracted text', () => {
    const hash = fileInputsHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(fileInputsHash({ ...base })).toBe(hash);
    expect(fileInputsHash({ ...base, sha256: 'cd'.repeat(32) })).not.toBe(hash);
    expect(fileInputsHash({ ...base, name: 'other.pdf' })).not.toBe(hash);
    expect(fileInputsHash({ ...base, mimeType: 'text/plain' })).not.toBe(hash);
    expect(fileInputsHash({ ...base, ref: 'FILE-4' })).not.toBe(hash);
    const other = fileSource([{ headings: ['Other'], body: 'everything different', page: 7 }], { outcome: 'text', truncated: true, pageCount: 9 });
    expect(fileInputsHash(other)).toBe(hash);
    expect(fileInputsHash(fileSource([], { outcome: 'failed' }))).toBe(hash);
    const bumped = createHash('sha256')
      .update(JSON.stringify({ kind: 'file', mimeType: 'application/pdf', name: 'contract.pdf', preparation: PREPARATION_VERSION + 1, ref: 'FILE-3', sha256: FILE_SHA }))
      .digest('hex');
    expect(bumped).not.toBe(hash);
    expect(
      createHash('sha256')
        .update(JSON.stringify({ kind: 'file', mimeType: 'application/pdf', name: 'contract.pdf', preparation: PREPARATION_VERSION, ref: 'FILE-3', sha256: FILE_SHA }))
        .digest('hex'),
    ).toBe(hash);
  });

  it('[core:chunk-file-hash] the hash and the chunks of tasks and docs stay identical to those from before the file chunker existed', () => {
    const p = (letter: string, size: number): string => letter.repeat(size);
    const projectionMd = [
      `Introduction ${p('i', 250)}`,
      `# Architecture\n\n${p('a', 250)}`,
      `## Database ##\n\n${p('b', 250)}`,
      '# Short\n\nLittle text.',
      `# Long\n\n${p('l', 2000)}\n\n${p('m', 2000)}\n\n${p('n', 1500)}`,
      '# End\n\nShort.',
      `### Jump\n\n${p('p', 250)}`,
    ].join('\n\n');
    const doc: DocChunkSource = { ...DOC, projectionMd };
    const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    expect(digest(chunkTask(TASK))).toBe('5e7d2682478e252a081f57e340c2e03ccd422af9c82a8a76295066d3e000bad7');
    expect(inputsHash(TASK)).toBe('0f79df8020e4b571cb01f1a9cf71acb0d062a68108555faca5c0275994fa8a78');
    expect(chunkDoc(doc)).toHaveLength(7);
    expect(digest(chunkDoc(doc))).toBe('039426e8b23d158edbc3f3c24f0f75128605b04012fed869f83ad4576a30d278');
    expect(inputsHash(doc)).toBe('ca937a4024c3cf6b06328eb8a59eafef31d8b50994399d14255d08b6824d9586');
  });
});

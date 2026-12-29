import { ChatSource } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { verifyCitations, type NumberedSource } from './chat-citations.ts';

function source(n: number, overrides: Partial<ChatSource> = {}): NumberedSource {
  return {
    n,
    source: ChatSource.parse({
      kind: 'task',
      id: `01a1f3b4-ad97-74f9-821d-571bf6b4b7${String(n).padStart(2, '0')}`,
      ref: `TASK-${String(n)}`,
      title: `Task ${String(n)}`,
      revision: n,
      where: 'Work',
      body: 'body',
      excerpt: `passage ${String(n)}`,
      citable: true,
      localOnly: false,
      spaceIds: [],
      mentions: [],
      task: { ref: `TASK-${String(n)}`, title: `Task ${String(n)}`, statusName: 'To do', statusGroup: 'not_started', priority: null, assigneeName: null, dueDate: null },
      ...overrides,
    }),
  };
}

describe('checked citations', () => {
  it('[ai:citation-outside-retrieved] each [n] of a retrieved source becomes a citation with the data from the server, in order, without repeats', () => {
    const doc = source(2, { kind: 'doc', ref: 'DOC-2', task: null, title: 'Minutes', mentions: ['FILE-5'] });
    const verified = verifyCitations('The deadline is Friday [2] and the contract is signed [1][2]. See TASK-1, DOC-2 and FILE-5.', [source(1), doc]);
    expect(verified.citations).toEqual([
      { n: 1, kind: 'task', ref: 'TASK-1', title: 'Task 1', revision: 1, excerpt: 'passage 1', where: 'Work', fileId: null },
      { n: 2, kind: 'doc', ref: 'DOC-2', title: 'Minutes', revision: 2, excerpt: 'passage 2', where: 'Work', fileId: null },
    ]);
    expect(verified.tasks.map((task) => task.ref)).toEqual(['TASK-1']);
    expect(verified.unsupported).toBe(0);
  });

  it('[ai:citation-outside-retrieved] a number that is not a source, a source that is not cited and an invented ref count as having no source', () => {
    const list = source(3, { kind: 'list', ref: null, citable: false, task: null, mentions: ['TASK-8'] });
    const verified = verifyCitations('Done [1], made-up [99], list [3]. See TASK-999999, TASK-999999 and TASK-8.', [source(1), list]);
    expect(verified.citations.map((citation) => citation.n)).toEqual([1]);
    expect(verified.unsupported).toBe(3);
  });

  it('[ai:citation-outside-retrieved] code, link definitions and Markdown links are left out of the check', () => {
    const text = ['[1]: https://example.com', 'Text [link](https://x) and `TASK-77 [5]`.', '```', 'DOC-9 [7]', '```', 'End [1].'].join('\n');
    const verified = verifyCitations(text, [source(1)]);
    expect(verified.citations.map((citation) => citation.n)).toEqual([1]);
    expect(verified.unsupported).toBe(0);
    expect(verifyCitations('[1]: definition at the start', [source(1)]).citations).toEqual([]);
    expect(verifyCitations('With nothing.', []).citations).toEqual([]);
  });

  it('[ai:chat-citation-with-file-id] only the file source generates the fileId, with the source id; task, doc and invented ref have none', () => {
    const file = source(3, { kind: 'file', ref: 'FILE-3', task: null, title: 'contract.pdf' });
    const doc = source(2, { kind: 'doc', ref: 'DOC-2', task: null, title: 'Minutes' });
    const verified = verifyCitations('Task [1], minutes [2], contract [3], made-up [4] and FILE-77.', [source(1), doc, file]);
    expect(verified.citations.map((citation) => [citation.ref, citation.fileId])).toEqual([
      ['TASK-1', null],
      ['DOC-2', null],
      ['FILE-3', file.source.id],
    ]);
    expect(verified.unsupported).toBe(2);
  });
});

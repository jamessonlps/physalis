import { describe, expect, it } from 'vitest';

import type { Attachment, Status, TaskDependency } from '#lib/domain';
import {
  attachmentKind,
  attachmentProblem,
  canLink,
  countWords,
  excerptOf,
  formatBytes,
  groupDependencies,
  hasPreview,
  openBlocked,
  openBlockers,
  readingMinutes,
} from '#lib/workspace';

const open: Status = { id: 's1', name: 'In progress', group: 'active' };
const closed: Status = { id: 's2', name: 'Done', group: 'closed' };

function link(id: string, kind: TaskDependency['kind'], ref: string, status: Status = open): TaskDependency {
  return { id, kind, task: { ref, title: ref, status, location: 'x' } };
}

describe('attachments', () => {
  it('formats sizes in the Brazilian format', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
  });

  it('classifies the type by MIME and by extension', () => {
    expect(attachmentKind('image/png')).toBe('image');
    expect(attachmentKind('application/octet-stream', 'minutes.PDF')).toBe('pdf');
    expect(attachmentKind('application/zip')).toBe('archive');
    expect(attachmentKind('application/x-foo')).toBe('other');
  });

  it('rejects an empty file or one above 25 MB', () => {
    expect(attachmentProblem({ name: 'a.png', size: 10 })).toBeNull();
    expect(attachmentProblem({ name: 'a.png', size: 0 })).toBe('a.png is empty.');
    expect(attachmentProblem({ name: 'large.mov', size: 26 * 1024 * 1024 })).toBe('large.mov is larger than 25 MB.');
  });

  it('shows a preview only for images and PDFs that are ready and have an address', () => {
    const base: Attachment = {
      id: 'a',
      name: 'x.png',
      mime: 'image/png',
      sizeBytes: 1,
      status: 'ready',
      progress: 100,
      error: null,
      uploadedBy: { id: 'eu', name: 'Eu', kind: 'human' },
      at: '2026-10-27T10:00:00-03:00',
      previewUrl: 'blob:x',
    };
    expect(hasPreview(base)).toBe(true);
    expect(hasPreview({ ...base, previewUrl: null })).toBe(false);
    expect(hasPreview({ ...base, status: 'uploading' })).toBe(false);
    expect(hasPreview({ ...base, mime: 'text/plain', name: 'x.txt' })).toBe(false);
  });
});

describe('dependencies', () => {
  const items = [link('1', 'blocked-by', 'TASK-1'), link('2', 'blocked-by', 'TASK-2', closed), link('3', 'blocks', 'TASK-3'), link('4', 'related', 'TASK-4')];

  it('groups in the panel order', () => {
    expect(groupDependencies(items).map((group) => [group.kind, group.items.length])).toEqual([
      ['blocked-by', 2],
      ['blocks', 1],
      ['related', 1],
    ]);
  });

  it('counts only the open tasks', () => {
    expect(openBlockers(items).map((item) => item.task.ref)).toEqual(['TASK-1']);
    expect(openBlocked(items).map((item) => item.task.ref)).toEqual(['TASK-3']);
  });

  it('rejects linking a task to itself, repeating a link, and blocking in both directions', () => {
    expect(canLink('TASK-9', 'TASK-9', 'related', items)).toMatch(/to itself/);
    expect(canLink('TASK-1', 'TASK-9', 'blocked-by', items)).toBe('Already linked this way.');
    expect(canLink('TASK-1', 'TASK-9', 'blocks', items)).toMatch(/the other way around/);
    expect(canLink('TASK-1', 'TASK-9', 'related', items)).toBeNull();
  });
});

describe('docs', () => {
  const md = '# Title\n\nText with [link](http://x) and [[Other note|nickname]] and **bold**.\n\n```ts\ncode()\n```\n- item one';

  it('strips the markup from the start of the text', () => {
    expect(excerptOf(md)).toBe('Title Text with link and nickname and bold. item one');
    expect(excerptOf('a'.repeat(20), 10)).toBe(`${'a'.repeat(10)}…`);
  });

  it('counts words and reading minutes', () => {
    expect(countWords('one two three')).toBe(3);
    expect(countWords('')).toBe(0);
    expect(readingMinutes(10)).toBe(1);
    expect(readingMinutes(1000)).toBe(5);
  });
});

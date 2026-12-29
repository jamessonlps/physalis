import { describe, expect, it } from 'vitest';

import { DOC_REF_PATTERN, linkRefs, openRefBy, refChipLabel, refTitleOf, TASK_REF_PATTERN } from './markdown-refs';

describe('[ui:doc-ref-chip-title] linkRefs', () => {
  it('turns DOC-n and TASK-n outside code into chips with the doc pattern', () => {
    expect(linkRefs('see DOC-12 and TASK-7', DOC_REF_PATTERN)).toBe('see [DOC-12](#ref:DOC-12) and [TASK-7](#ref:TASK-7)');
  });

  it('leaves DOC-n alone with the task pattern', () => {
    expect(linkRefs('DOC-12 and TASK-7', TASK_REF_PATTERN)).toBe('DOC-12 and [TASK-7](#ref:TASK-7)');
  });

  it('does not touch the refs inside inline code or a code block', () => {
    const text = 'a `DOC-1` b\n```\nTASK-2 DOC-3\n```\nc DOC-4';
    expect(linkRefs(text, DOC_REF_PATTERN)).toBe('a `DOC-1` b\n```\nTASK-2 DOC-3\n```\nc [DOC-4](#ref:DOC-4)');
  });

  it('does not match a ref glued to other letters or digits', () => {
    expect(linkRefs('XDOC-1 DOC-1x', DOC_REF_PATTERN)).toBe('XDOC-1 DOC-1x');
  });
});

describe('[ui:doc-ref-chip-title] the chip label', () => {
  it('reads the code and the title', () => {
    expect(refChipLabel('DOC-12', 'v1 plan')).toBe('DOC-12 · v1 plan');
  });

  it('keeps only the code when the title is missing or blank', () => {
    expect(refChipLabel('DOC-12', undefined)).toBe('DOC-12');
    expect(refChipLabel('DOC-12', '   ')).toBe('DOC-12');
  });

  it('finds the known title of a ref and ignores a missing or blank one', () => {
    const titles = { 'DOC-1': '  Plan ', 'DOC-2': ' ' };
    expect(refTitleOf(titles, 'DOC-1')).toBe('Plan');
    expect(refTitleOf(titles, 'DOC-2')).toBeUndefined();
    expect(refTitleOf(titles, 'DOC-3')).toBeUndefined();
    expect(refTitleOf(undefined, 'DOC-1')).toBeUndefined();
  });
});

describe('[ui:doc-ref-chip-title] a click on a chip', () => {
  it('follows the ref prefix and is not a button without both functions', () => {
    const opened: string[] = [];
    const open = openRefBy(
      (ref) => opened.push(`task:${ref}`),
      (ref) => opened.push(`doc:${ref}`),
    );
    open?.('DOC-3');
    open?.('TASK-4');
    expect(opened).toEqual(['doc:DOC-3', 'task:TASK-4']);
    expect(openRefBy(undefined, undefined)).toBeUndefined();
    const onlyTask = openRefBy((ref) => opened.push(ref), undefined);
    onlyTask?.('DOC-9');
    expect(opened).toHaveLength(2);
  });
});

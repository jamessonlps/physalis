import { LINK_TARGETS_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  extractReferences,
  extractSourceReferences,
  LINK_GENERATION,
  LINK_TRANSFORM_VERSION,
  linkInputsHash,
  linkSourceTexts,
  planLinkChanges,
  wikilinkKey,
} from './link-extraction.ts';

describe('[core:link-extraction-rules] refs', () => {
  it('[core:link-extraction-rules] finds TASK-n and DOC-n in the order they appear, without repeating', () => {
    const found = extractReferences('See DOC-3, after TASK-12 and again TASK-12; also DOC-3 and TASK-7.');
    expect(found).toEqual({ refs: ['DOC-3', 'TASK-12', 'TASK-7'], wikilinks: [] });
  });

  it('[core:link-extraction-rules] the ref needs a word boundary: a letter, number or _ stuck to it does not count; punctuation does', () => {
    const found = extractReferences('XTASK-1 TASK-1x TASK-2_ _TASK-3 áTASK-4 (TASK-5), "DOC-6". TASK-7/DOC-8 and TASK-9-a');
    expect(found.refs).toEqual(['TASK-5', 'DOC-6', 'TASK-7', 'DOC-8', 'TASK-9']);
  });

  it('[core:link-extraction-rules] only in uppercase and without a leading zero', () => {
    expect(extractReferences('task-1 Task-2 doc-3 TASK-0 TASK-01 DOC-00 FILE-1 TASK- TASK').refs).toEqual([]);
  });

  it('[core:link-extraction-rules] [[TASK-12]] also counts as a ref, with an alias, section or block, and does not become a wikilink', () => {
    const found = extractReferences('[[TASK-12]] [[DOC-4|the plan]] [[TASK-12#section]] [[TASK-9#^block]]');
    expect(found).toEqual({ refs: ['TASK-12', 'DOC-4', 'TASK-9'], wikilinks: [] });
  });

  it('[core:link-extraction-rules] a ref inside a title wikilink does not count as a ref', () => {
    expect(extractReferences('[[Plan of TASK-12]]')).toEqual({ refs: [], wikilinks: ['plan of task-12'] });
  });
});

describe('[core:link-extraction-rules] wikilinks', () => {
  it('[core:link-extraction-rules] the target is the title in NFC, trimmed and without case; alias, section and block are left out', () => {
    const found = extractReferences('[[Plan]] [[ Plan |alias]] [[PLAN#Section]] [[plan#^abc123]] [[Plan#Section|alias]] [[Café]] [[Café]]');
    expect(found.wikilinks).toEqual(['plan', 'café']);
    expect(wikilinkKey('Café | x')).toBe('café');
    expect(wikilinkKey('A#b|c')).toBe('a');
  });

  it('[core:link-extraction-rules] an empty target is ignored', () => {
    expect(extractReferences('[[]] [[ ]] [[#only section]] [[|only alias]] [[#^block]]')).toEqual({ refs: [], wikilinks: [] });
  });

  it('[core:link-extraction-rules] unbalanced brackets, or ones that cross a line, are not wikilinks', () => {
    expect(extractReferences('[[open\nclosed]] [[loose] [one]]').wikilinks).toEqual([]);
  });

  it('[core:link-extraction-rules] the order of appearance holds between refs and wikilinks, each list in its own order', () => {
    const found = extractReferences('[[Beta]] TASK-2 [[Alfa]] DOC-1 [[beta]]');
    expect(found).toEqual({ refs: ['TASK-2', 'DOC-1'], wikilinks: ['beta', 'alfa'] });
  });
});

describe('[core:link-extraction-rules] code', () => {
  it('[core:link-extraction-rules] a fenced block with ``` or ~~~ is ignored, until it closes', () => {
    const text = ['before TASK-1', '```ts', 'TASK-2 [[Inside]]', '```', 'middle TASK-3', '~~~', 'DOC-4', '~~~', 'after DOC-5'].join('\n');
    expect(extractReferences(text)).toEqual({ refs: ['TASK-1', 'TASK-3', 'DOC-5'], wikilinks: [] });
  });

  it('[core:link-extraction-rules] the fence only closes with the same mark and an equal or greater length; if it never closes, it runs to the end', () => {
    const different = ['````', 'TASK-1', '```', 'TASK-2', '````', 'TASK-3'].join('\n');
    expect(extractReferences(different).refs).toEqual(['TASK-3']);
    const tilde = ['~~~', 'TASK-1', '```', 'TASK-2', '~~~', 'TASK-3'].join('\n');
    expect(extractReferences(tilde).refs).toEqual(['TASK-3']);
    expect(extractReferences('TASK-1\n```\nTASK-2\nTASK-3').refs).toEqual(['TASK-1']);
  });

  it('[core:link-extraction-rules] inline code is ignored, with single or double backticks', () => {
    expect(extractReferences('`TASK-1` and ``DOC-2 `x` [[A]]`` and TASK-3 `[[B]]`').refs).toEqual(['TASK-3']);
    expect(extractReferences('`TASK-1` and ``DOC-2 `x` [[A]]`` and TASK-3 `[[B]]`').wikilinks).toEqual([]);
  });

  it('[core:link-extraction-rules] a stray backtick does not swallow the rest, and inline code does not cross a blank line', () => {
    expect(extractReferences('one ` loose TASK-1\n\nanother ` here TASK-2').refs).toEqual(['TASK-1', 'TASK-2']);
  });
});

describe('[core:link-extraction-rules] target cap', () => {
  it('[core:link-extraction-rules] going past LINK_TARGETS_MAX, the rest is ignored (refs and wikilinks together)', () => {
    const refs = Array.from({ length: LINK_TARGETS_MAX + 50 }, (_unused, index) => `TASK-${String(index + 1)}`).join(' ');
    expect(extractReferences(refs).refs).toHaveLength(LINK_TARGETS_MAX);
    expect(extractReferences(refs).refs[0]).toBe('TASK-1');
    const mixed = [...Array.from({ length: 150 }, (_unused, index) => `TASK-${String(index + 1)}`), ...Array.from({ length: 100 }, (_unused, index) => `[[Note ${String(index)}]]`)].join(' ');
    const found = extractReferences(mixed);
    expect(found.refs).toHaveLength(150);
    expect(found.wikilinks).toHaveLength(LINK_TARGETS_MAX - 150);
  });

  it('[core:link-extraction-rules] the whole source has the same cap, and a repetition across texts counts once', () => {
    const task = { kind: 'task', bodyMd: 'TASK-1 [[Plan]]', comments: [{ id: 'c1', bodyMd: 'TASK-1 DOC-2' }, { id: 'c2', bodyMd: '```\nTASK-9\n' }, { id: 'c3', bodyMd: 'TASK-3' }] } as const;
    expect(extractSourceReferences(task)).toEqual({ refs: ['TASK-1', 'DOC-2', 'TASK-3'], wikilinks: ['plan'] });
    const many = { kind: 'task', bodyMd: '', comments: [{ id: 'c', bodyMd: Array.from({ length: 300 }, (_unused, index) => `TASK-${String(index + 1)}`).join(' ') }] } as const;
    expect(extractSourceReferences(many).refs).toHaveLength(LINK_TARGETS_MAX);
    const full = { kind: 'task', bodyMd: Array.from({ length: LINK_TARGETS_MAX }, (_unused, index) => `TASK-${String(index + 1)}`).join(' '), comments: [{ id: 'c', bodyMd: 'TASK-999 [[Outside the cap]]' }] } as const;
    const capped = extractSourceReferences(full);
    expect(capped.refs).toHaveLength(LINK_TARGETS_MAX);
    expect(capped.refs).not.toContain('TASK-999');
    expect(capped.wikilinks).toEqual([]);
  });
});

describe('[core:link-extraction-rules] source and plan', () => {
  it('[core:link-extraction-rules] in a doc only the projection counts; in a task, the description and the comments; the title never gets in', () => {
    const doc = { kind: 'doc', bodyMd: 'DOC-1', comments: [{ id: 'c', bodyMd: 'TASK-9' }] } as const;
    expect(linkSourceTexts(doc)).toEqual(['DOC-1']);
    expect(extractSourceReferences(doc).refs).toEqual(['DOC-1']);
    const task = { kind: 'task', bodyMd: 'desc', comments: [{ id: 'c', bodyMd: 'com' }] } as const;
    expect(linkSourceTexts(task)).toEqual(['desc', 'com']);
  });

  it('[core:link-extraction-rules] the entry hash changes with the text, the comment and the type, not with key order', () => {
    const base = { kind: 'task', bodyMd: 'text', comments: [{ id: 'c1', bodyMd: 'one' }] } as const;
    const same = linkInputsHash({ ...base, comments: [{ bodyMd: 'one', id: 'c1' }] });
    expect(linkInputsHash(base)).toBe(same);
    expect(linkInputsHash(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(linkInputsHash({ ...base, bodyMd: 'other' })).not.toBe(same);
    expect(linkInputsHash({ ...base, comments: [{ id: 'c1', bodyMd: 'two' }] })).not.toBe(same);
    expect(linkInputsHash({ ...base, comments: [] })).not.toBe(same);
    expect(linkInputsHash({ ...base, kind: 'doc' })).not.toBe(same);
    expect(linkInputsHash({ kind: 'task', bodyMd: 'Café', comments: [] })).toBe(linkInputsHash({ kind: 'task', bodyMd: 'Café', comments: [] }));
  });

  it('[core:link-extraction-rules] planLinkChanges inserts what is missing and deletes what left, without touching what stayed', () => {
    expect(planLinkChanges(['a', 'b', 'c'], ['b', 'c', 'd'])).toEqual({ insert: ['d'], remove: ['a'] });
    expect(planLinkChanges([], ['x', 'y', 'x'])).toEqual({ insert: ['x', 'y'], remove: [] });
    expect(planLinkChanges(['x', 'y', 'x'], [])).toEqual({ insert: [], remove: ['x', 'y'] });
    expect(planLinkChanges(['a', 'b'], ['b', 'a'])).toEqual({ insert: [], remove: [] });
  });

  it('[core:link-extraction-rules] the generation and the transform version', () => {
    expect([LINK_GENERATION, LINK_TRANSFORM_VERSION]).toEqual([1, 'link-v1']);
  });
});

import { describe, expect, it } from 'vitest';
import {
  compareFingerprints,
  computeBlockDiff,
  docContentHash,
  LCS_CELL_LIMIT,
  locateRestoreHunks,
  planRestoreHunks,
  shortBlockFingerprint,
  versionSummary,
} from './block-diff.ts';

const MARK = '[core:block-diff]';

describe(`${MARK} the block diff of the docs`, () => {
  it(`${MARK} equal lists give no hunk and keep every block`, () => {
    const diff = computeBlockDiff(['a', 'b'], ['a', 'b']);
    expect(diff.hunks).toEqual([]);
    expect([...diff.retainedSet]).toEqual([0, 1]);
  });

  it(`${MARK} insertion, removal and replacement in the middle, with the equal prefix and suffix retained`, () => {
    expect(computeBlockDiff(['a', 'c'], ['a', 'b', 'c']).hunks).toEqual([{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 1 }]);
    expect(computeBlockDiff(['a', 'b', 'c'], ['a', 'c']).hunks).toEqual([{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 0 }]);
    const replaced = computeBlockDiff(['a', 'b', 'c'], ['a', 'x', 'c']);
    expect(replaced.hunks).toEqual([{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }]);
    expect([...replaced.retainedSet].sort()).toEqual([0, 2]);
  });

  it(`${MARK} the LCS keeps the anchors of the middle and emits one hunk per gap`, () => {
    const diff = computeBlockDiff(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'z', 'c']);
    expect(diff.hunks).toEqual([
      { oldStart: 1, oldCount: 1, newStart: 1, newCount: 0 },
      { oldStart: 3, oldCount: 1, newStart: 2, newCount: 1 },
    ]);
    expect([...diff.retainedSet].sort()).toEqual([0, 2, 4]);
  });

  it(`${MARK} an insertion right before an anchor of the middle and two anchors in a row`, () => {
    expect(computeBlockDiff(['s', 'b', 'c', 'e'], ['s', 'n', 'b', 'c', 'f']).hunks).toEqual([
      { oldStart: 1, oldCount: 0, newStart: 1, newCount: 1 },
      { oldStart: 3, oldCount: 1, newStart: 4, newCount: 1 },
    ]);
  });

  it(`${MARK} above the cell limit the middle is a single hunk`, () => {
    const size = Math.ceil(Math.sqrt(LCS_CELL_LIMIT)) + 1;
    const before = Array.from({ length: size }, (_value, index) => `o${String(index)}`);
    const after = before.map((key, index) => (index % 2 === 0 ? key : `n${String(index)}`));
    after[0] = 'first';
    after[size - 1] = 'last';
    expect(computeBlockDiff(before, after).hunks).toEqual([{ oldStart: 0, oldCount: size, newStart: 0, newCount: size }]);
    expect(LCS_CELL_LIMIT).toBe(250_000);
  });

  it(`${MARK} the short fingerprint has 16 hexadecimal digits and the content hash depends on every block and its order`, () => {
    const fingerprint = shortBlockFingerprint('{"type":"p"}\u0000Text');
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(shortBlockFingerprint('{"type":"p"}\u0000Text')).toBe(fingerprint);
    expect(shortBlockFingerprint('{"type":"h1"}\u0000Text')).not.toBe(fingerprint);
    expect(docContentHash(['a', 'b'])).toMatch(/^[0-9a-f]{64}$/);
    expect(docContentHash(['a', 'b'])).not.toBe(docContentHash(['b', 'a']));
    expect(docContentHash(['a', 'b'])).not.toBe(docContentHash(['a']));
  });

  it(`${MARK} the hunks of a comparison: kinds, the prefix of the comparison and stable ids that differ by content`, () => {
    const previous = compareFingerprints('previous', ['a', 'b', 'c'], ['a', 'x', 'c', 'd']);
    expect(previous.map((hunk) => hunk.kind)).toEqual(['changed', 'added']);
    expect(previous.every((hunk) => hunk.id.startsWith('p:'))).toBe(true);
    const removed = compareFingerprints('current', ['a', 'b'], ['a']);
    expect(removed).toMatchObject([{ kind: 'removed', oldStart: 1, oldCount: 1, newCount: 0 }]);
    expect(removed[0]?.id).toMatch(/^c:[0-9a-f]{16}$/);
    expect(compareFingerprints('current', ['a', 'b'], ['a'])).toEqual(removed);
    expect(compareFingerprints('current', ['a', 'z'], ['a'])[0]?.id).not.toBe(removed[0]?.id);
    expect(compareFingerprints('previous', ['a', 'b'], ['a'])[0]?.id).not.toBe(removed[0]?.id);
  });

  it(`${MARK} the summary counts the smaller side of each hunk as changed and the rest as added or removed`, () => {
    expect(versionSummary([], ['a', 'b'])).toEqual({ added: 2, removed: 0, changed: 0 });
    expect(versionSummary(['a', 'b', 'c'], ['a', 'x', 'y', 'c'])).toEqual({ added: 1, removed: 0, changed: 1 });
    expect(versionSummary(['a', 'b', 'c'], ['x'])).toEqual({ added: 0, removed: 2, changed: 1 });
    expect(versionSummary(['a'], ['a'])).toEqual({ added: 0, removed: 0, changed: 0 });
  });
});

describe(`${MARK} the plan of a restore of some passages`, () => {
  const version = ['p', 'q', 'r', 's'];
  const base = ['p', 'r', 'x'];

  it(`${MARK} each chosen passage carries the ranges, the expected fingerprints and the anchors (null at the doc edges)`, () => {
    const hunks = compareFingerprints('current', version, base);
    const plan = planRestoreHunks(version, base, hunks.map((hunk) => hunk.id));
    expect(plan).toEqual([
      { id: hunks[0]?.id, versionStart: 1, versionCount: 1, baseStart: 1, baseCount: 0, expected: [], anchorBefore: 'p', anchorAfter: 'r' },
      { id: hunks[1]?.id, versionStart: 3, versionCount: 1, baseStart: 2, baseCount: 1, expected: ['x'], anchorBefore: 'r', anchorAfter: null },
    ]);
    const first = planRestoreHunks(['n', 'a'], ['a'], compareFingerprints('current', ['n', 'a'], ['a']).map((hunk) => hunk.id));
    expect(first).toMatchObject([{ baseStart: 0, anchorBefore: null, anchorAfter: 'a' }]);
    expect(planRestoreHunks(version, base, ['c:0000000000000000'])).toBeNull();
  });

  it(`${MARK} the live doc with the base content uses the base positions, even with repeated blocks`, () => {
    const repeatedVersion = ['e', 'e', 'k', 'e', 'e'];
    const repeatedBase = ['e', 'e', 'e', 'e'];
    const ids = compareFingerprints('current', repeatedVersion, repeatedBase).map((hunk) => hunk.id);
    const plan = planRestoreHunks(repeatedVersion, repeatedBase, ids);
    expect(plan).not.toBeNull();
    expect(locateRestoreHunks(repeatedBase, docContentHash(repeatedBase), plan ?? [])).toEqual([{ oldStart: 2, oldCount: 0, newStart: 2, newCount: 1 }]);
  });

  it(`${MARK} a changed live doc finds each passage between its anchors; two passages share an anchor`, () => {
    const v = ['a', 'b', 'c', 'd', 'e'];
    const b = ['a', 'c', 'e'];
    const plan = planRestoreHunks(v, b, compareFingerprints('current', v, b).map((hunk) => hunk.id)) ?? [];
    expect(plan.map((hunk) => [hunk.anchorBefore, hunk.anchorAfter])).toEqual([
      ['a', 'c'],
      ['c', 'e'],
    ]);
    const live = ['new', 'a', 'c', 'e'];
    expect(locateRestoreHunks(live, docContentHash(b), plan)).toEqual([
      { oldStart: 2, oldCount: 0, newStart: 1, newCount: 1 },
      { oldStart: 3, oldCount: 0, newStart: 3, newCount: 1 },
    ]);
  });

  it(`${MARK} a passage that changed, occurs twice or lost its edge is refused (nothing applies)`, () => {
    const v = ['a', 'b', 'c'];
    const b = ['a', 'x', 'c'];
    const plan = planRestoreHunks(v, b, compareFingerprints('current', v, b).map((hunk) => hunk.id)) ?? [];
    expect(locateRestoreHunks(['a', 'y', 'c'], docContentHash(b), plan)).toBeNull();
    expect(locateRestoreHunks(['a', 'x', 'c', 'a', 'x', 'c'], docContentHash(b), plan)).toBeNull();
    expect(locateRestoreHunks(['z', 'a', 'x', 'c', 'w'], docContentHash(b), plan)).toEqual([{ oldStart: 2, oldCount: 1, newStart: 1, newCount: 1 }]);
    const atStart = planRestoreHunks(['n', 'a'], ['a'], compareFingerprints('current', ['n', 'a'], ['a']).map((hunk) => hunk.id)) ?? [];
    expect(locateRestoreHunks(['z', 'a'], docContentHash(['a']), atStart)).toBeNull();
    const atEnd = planRestoreHunks(['a', 'n'], ['a'], compareFingerprints('current', ['a', 'n'], ['a']).map((hunk) => hunk.id)) ?? [];
    expect(locateRestoreHunks(['a', 'z'], docContentHash(['a']), atEnd)).toBeNull();
  });

  it(`${MARK} two located passages that overlap are refused`, () => {
    const plan = [
      { id: 'c:0000000000000001', versionStart: 0, versionCount: 1, baseStart: 0, baseCount: 2, expected: ['a', 'b'], anchorBefore: null, anchorAfter: null },
      { id: 'c:0000000000000002', versionStart: 1, versionCount: 1, baseStart: 1, baseCount: 1, expected: ['b'], anchorBefore: null, anchorAfter: null },
    ];
    expect(locateRestoreHunks(['a', 'b'], docContentHash(['a', 'b']), plan)).toBeNull();
  });
});

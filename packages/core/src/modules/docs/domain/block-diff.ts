import { createHash } from 'node:crypto';
import type { DocRestoreHunk, DocVersionCompare, DocVersionHunkKind, DocVersionSummary } from '@physalis/contracts';

export const LCS_CELL_LIMIT = 250_000;

export interface BlockDiffHunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
}

export interface BlockDiff {
  readonly retainedSet: ReadonlySet<number>;
  readonly hunks: readonly BlockDiffHunk[];
}

export function computeBlockDiff(oldKeys: readonly string[], newKeys: readonly string[]): BlockDiff {
  const oldLen = oldKeys.length;
  const newLen = newKeys.length;
  let prefix = 0;
  while (prefix < oldLen && prefix < newLen && oldKeys[prefix] === newKeys[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < oldLen - prefix && suffix < newLen - prefix && oldKeys[oldLen - 1 - suffix] === newKeys[newLen - 1 - suffix]) {
    suffix += 1;
  }

  const retainedSet = new Set<number>();
  for (let i = 0; i < prefix; i += 1) retainedSet.add(i);

  const oldMidEnd = oldLen - suffix;
  const newMidEnd = newLen - suffix;
  const midOldLen = oldMidEnd - prefix;
  const midNewLen = newMidEnd - prefix;
  const hunks: BlockDiffHunk[] = [];

  if (midOldLen > 0 && midNewLen > 0 && midOldLen * midNewLen <= LCS_CELL_LIMIT) {
    const anchors = computeLcsPairs(oldKeys, newKeys, prefix, oldMidEnd, prefix, newMidEnd);
    let prevOld = prefix;
    let prevNew = prefix;
    for (const [matchOld, matchNew] of anchors) {
      if (matchOld > prevOld || matchNew > prevNew) {
        hunks.push({ oldStart: prevOld, oldCount: matchOld - prevOld, newStart: prevNew, newCount: matchNew - prevNew });
      }
      retainedSet.add(matchOld);
      prevOld = matchOld + 1;
      prevNew = matchNew + 1;
    }
    hunks.push({ oldStart: prevOld, oldCount: oldMidEnd - prevOld, newStart: prevNew, newCount: newMidEnd - prevNew });
  } else if (midOldLen > 0 || midNewLen > 0) {
    hunks.push({ oldStart: prefix, oldCount: midOldLen, newStart: prefix, newCount: midNewLen });
  }

  for (let i = oldMidEnd; i < oldLen; i += 1) retainedSet.add(i);
  return { retainedSet, hunks };
}

function computeLcsPairs(
  oldKeys: readonly string[],
  newKeys: readonly string[],
  oldStart: number,
  oldEnd: number,
  newStart: number,
  newEnd: number,
): [number, number][] {
  const rows = oldEnd - oldStart;
  const cols = newEnd - newStart;
  const stride = cols + 1;
  const view = new DataView(new ArrayBuffer((rows + 1) * stride * 4));
  const at = (r: number, c: number): number => view.getUint32((r * stride + c) * 4);
  const set = (r: number, c: number, value: number): void => {
    view.setUint32((r * stride + c) * 4, value);
  };
  for (let r = rows - 1; r >= 0; r -= 1) {
    const oldKey = oldKeys[oldStart + r];
    for (let c = cols - 1; c >= 0; c -= 1) {
      set(r, c, oldKey === newKeys[newStart + c] ? at(r + 1, c + 1) + 1 : Math.max(at(r + 1, c), at(r, c + 1)));
    }
  }
  const pairs: [number, number][] = [];
  let r = 0;
  let c = 0;
  while (r < rows && c < cols) {
    if (oldKeys[oldStart + r] === newKeys[newStart + c]) {
      pairs.push([oldStart + r, newStart + c]);
      r += 1;
      c += 1;
    } else if (at(r + 1, c) >= at(r, c + 1)) {
      r += 1;
    } else {
      c += 1;
    }
  }
  return pairs;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function shortBlockFingerprint(fingerprint: string): string {
  return sha256(fingerprint).slice(0, 16);
}

export function docContentHash(fingerprints: readonly string[]): string {
  return sha256(fingerprints.join('\n'));
}

export interface ComparedHunk extends BlockDiffHunk {
  readonly id: string;
  readonly kind: DocVersionHunkKind;
}

const COMPARE_PREFIX: Record<DocVersionCompare, string> = { previous: 'p', current: 'c' };

export function compareFingerprints(compare: DocVersionCompare, before: readonly string[], after: readonly string[]): ComparedHunk[] {
  return computeBlockDiff(before, after).hunks.map((hunk) => {
    const removed = before.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount);
    const added = after.slice(hunk.newStart, hunk.newStart + hunk.newCount);
    const id = `${COMPARE_PREFIX[compare]}:${sha256(`${String(hunk.oldStart)}:${String(hunk.newStart)}:${removed.join(',')}|${added.join(',')}`).slice(0, 16)}`;
    const kind: DocVersionHunkKind = hunk.oldCount === 0 ? 'added' : hunk.newCount === 0 ? 'removed' : 'changed';
    return { ...hunk, id, kind };
  });
}

export function versionSummary(before: readonly string[], after: readonly string[]): DocVersionSummary {
  const summary = { added: 0, removed: 0, changed: 0 };
  for (const hunk of computeBlockDiff(before, after).hunks) {
    const changed = Math.min(hunk.oldCount, hunk.newCount);
    summary.changed += changed;
    summary.added += hunk.newCount - changed;
    summary.removed += hunk.oldCount - changed;
  }
  return summary;
}

export function planRestoreHunks(version: readonly string[], base: readonly string[], ids: readonly string[]): DocRestoreHunk[] | null {
  const hunks = compareFingerprints('current', version, base);
  const chosen = hunks.filter((hunk) => ids.includes(hunk.id));
  if (chosen.length !== ids.length) return null;
  return restoreHunksOf(chosen, base);
}

export function planAllRestoreHunks(version: readonly string[], base: readonly string[]): DocRestoreHunk[] {
  return restoreHunksOf(compareFingerprints('current', version, base), base);
}

function restoreHunksOf(chosen: ReturnType<typeof compareFingerprints>, base: readonly string[]): DocRestoreHunk[] {
  return chosen.map((hunk) => ({
    id: hunk.id,
    versionStart: hunk.oldStart,
    versionCount: hunk.oldCount,
    baseStart: hunk.newStart,
    baseCount: hunk.newCount,
    expected: base.slice(hunk.newStart, hunk.newStart + hunk.newCount),
    anchorBefore: base[hunk.newStart - 1] ?? null,
    anchorAfter: base[hunk.newStart + hunk.newCount] ?? null,
  }));
}

function occurrences(live: readonly string[], hunk: DocRestoreHunk): number[] {
  const before = hunk.anchorBefore === null ? [] : [hunk.anchorBefore];
  const after = hunk.anchorAfter === null ? [] : [hunk.anchorAfter];
  const pattern = [...before, ...hunk.expected, ...after];
  const found: number[] = [];
  for (let start = 0; start + pattern.length <= live.length; start += 1) {
    const atEdges = (before.length > 0 || start === 0) && (after.length > 0 || start + pattern.length === live.length);
    if (atEdges && pattern.every((key, index) => live[start + index] === key)) found.push(start + before.length);
  }
  return found;
}

export function locateRestoreHunk(live: readonly string[], hunk: DocRestoreHunk, same: boolean): BlockDiffHunk | null {
  let start = hunk.baseStart;
  if (!same) {
    const found = occurrences(live, hunk);
    const only = found.pop();
    if (only === undefined || found.length > 0) return null;
    start = only;
  }
  return { oldStart: start, oldCount: hunk.baseCount, newStart: hunk.versionStart, newCount: hunk.versionCount };
}

export function locateRestoreHunks(live: readonly string[], baseContentHash: string, hunks: readonly DocRestoreHunk[]): BlockDiffHunk[] | null {
  const located: BlockDiffHunk[] = [];
  const same = docContentHash(live) === baseContentHash;
  for (const hunk of hunks) {
    const found = locateRestoreHunk(live, hunk, same);
    if (found === null) return null;
    located.push(found);
  }
  located.sort((left, right) => left.oldStart - right.oldStart);
  for (const [index, current] of located.entries()) {
    const previous = located[index - 1];
    if (previous !== undefined && previous.oldStart + previous.oldCount > current.oldStart) return null;
  }
  return located;
}

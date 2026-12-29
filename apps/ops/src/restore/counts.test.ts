import { describe, expect, it } from 'vitest';
import { countsMatch, totalRows } from './counts.ts';

describe('counts of the restored database', () => {
  const manifest = { 'public.tasks': 12, 'public.items': 12, 'drizzle.__drizzle_migrations': 9 };

  it('[ops:restore-counts] equal to those of the manifest, in any order: they match', () => {
    expect(countsMatch(manifest, { 'drizzle.__drizzle_migrations': 9, 'public.items': 12, 'public.tasks': 12 })).toBe(true);
    expect(countsMatch({}, {})).toBe(true);
  });

  it('[ops:restore-counts] one row more or less in a table does not match', () => {
    expect(countsMatch(manifest, { ...manifest, 'public.tasks': 11 })).toBe(false);
    expect(countsMatch(manifest, { ...manifest, 'public.items': 13 })).toBe(false);
  });

  it('[ops:restore-counts] a table more, fewer or swapped does not match', () => {
    expect(countsMatch(manifest, { ...manifest, 'public.extra': 0 })).toBe(false);
    expect(countsMatch(manifest, { 'public.tasks': 12, 'public.items': 12 })).toBe(false);
    expect(countsMatch(manifest, { 'public.tasks': 12, 'public.items': 12, 'public.another': 9 })).toBe(false);
  });

  it('[ops:restore-counts] the total adds up the rows of all the tables', () => {
    expect(totalRows(manifest)).toBe(33);
    expect(totalRows({})).toBe(0);
  });
});

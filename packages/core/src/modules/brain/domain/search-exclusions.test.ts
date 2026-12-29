import { describe, expect, it } from 'vitest';
import { splitExclusions } from './search-exclusions.ts';

describe('[core:query-exclusions] the excluded terms of a query', () => {
  it('[core:query-exclusions] a word or a phrase after a hyphen leaves the query, and the rest stays as it is', () => {
    expect(splitExclusions('report -draft')).toEqual({ wanted: 'report', excluded: ['draft'] });
    expect(splitExclusions('report -"first draft" -old')).toEqual({ wanted: 'report', excluded: ['"first draft"', 'old'] });
    expect(splitExclusions('-draft report')).toEqual({ wanted: 'report', excluded: ['draft'] });
    expect(splitExclusions('-draft')).toEqual({ wanted: '', excluded: ['draft'] });
  });

  it('[core:query-exclusions] a hyphen inside a word, inside quotes or alone excludes nothing', () => {
    for (const query of ['check-in', 'TASK-42', '"report -draft"', 'report - draft', 'report or draft', '']) {
      expect(splitExclusions(query)).toEqual({ wanted: query, excluded: [] });
    }
  });

  it('[core:query-exclusions] a quote left open goes to the end of the query', () => {
    expect(splitExclusions('report -"first draft')).toEqual({ wanted: 'report', excluded: ['"first draft'] });
    expect(splitExclusions('"report -draft')).toEqual({ wanted: '"report -draft', excluded: [] });
  });
});

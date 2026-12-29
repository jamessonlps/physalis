import { it, expect, describe } from 'vitest';

import { archivedKeys, keysAffectedByArchiveWrite } from './archive';
import { queryKeys, keysAffectedByTaskWrite } from './index';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('[web-api:archive] archive and restore', () => {

  it('[web-api:archive] the archived key sits under the workspace and takes the trimmed search; archive and restore invalidate what a task write invalidates, and the archived ones', () => {
    expect(archivedKeys.list(WS, 'café')).toEqual(['workspace', WS, 'archived', { q: 'café' }]);
    expect(archivedKeys.list(WS, '  café ')).toEqual(archivedKeys.list(WS, 'café'));
    expect(archivedKeys.list(WS, '  ')).toEqual(archivedKeys.list(WS, ''));
    expect(archivedKeys.list(WS, 'a')).not.toEqual(archivedKeys.list(WS, 'b'));
    expect(archivedKeys.list(WS, 'a').slice(0, 3)).toEqual(archivedKeys.all(WS));
    expect(archivedKeys.all(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(archivedKeys.all(WS)).not.toEqual(archivedKeys.all(id(999)));

    expect(keysAffectedByArchiveWrite(WS)).toEqual([...keysAffectedByTaskWrite(WS), archivedKeys.all(WS)]);
    expect(keysAffectedByArchiveWrite(WS)).toEqual(
      expect.arrayContaining([queryKeys.lists(WS), queryKeys.tasks(WS), queryKeys.myWorkAll(WS), queryKeys.searches(WS), queryKeys.hierarchy(WS), archivedKeys.all(WS)]),
    );
  });
});

describe('[web-api:archived-pagination] pages of the archived-tasks list', () => {

  it('[web-api:archived-pagination] the key changes with the trimmed search: another search is another query, and spaces around it do not change the query', () => {
    expect(archivedKeys.list(WS, '  café ')).toEqual(archivedKeys.list(WS, 'café'));
    expect(archivedKeys.list(WS, 'café')).not.toEqual(archivedKeys.list(WS, 'cafe'));
    expect(archivedKeys.list(WS, '   ')).toEqual(archivedKeys.list(WS, ''));
  });
});

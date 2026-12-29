import { it, expect, describe } from 'vitest';

import { archivedKeys } from './archive';
import { archivedDocKeys, keysAffectedByDocRestore } from './archived-docs';
import { queryKeys, keysAffectedByDocWrite } from './index';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('[web-api:restore-doc] restore archived doc', () => {

  it('[web-api:restore-doc] the archived-doc keys sit under the workspace and take the trimmed search; restoring invalidates the docs, the hierarchy, the searches and the archived ones', () => {
    expect(archivedDocKeys.list(WS, 'café')).toEqual(['workspace', WS, 'archived-docs', { q: 'café' }]);
    expect(archivedDocKeys.list(WS, '  café ')).toEqual(archivedDocKeys.list(WS, 'café'));
    expect(archivedDocKeys.list(WS, '  ')).toEqual(archivedDocKeys.list(WS, ''));
    expect(archivedDocKeys.list(WS, 'a')).not.toEqual(archivedDocKeys.list(WS, 'b'));
    expect(archivedDocKeys.list(WS, 'a').slice(0, 3)).toEqual(archivedDocKeys.all(WS));
    expect(archivedDocKeys.all(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(archivedDocKeys.all(WS)).not.toEqual(archivedDocKeys.all(id(999)));
    expect(archivedDocKeys.all(WS)).not.toEqual(archivedKeys.all(WS));

    expect(keysAffectedByDocRestore(WS)).toEqual([...keysAffectedByDocWrite(WS), queryKeys.searches(WS), archivedDocKeys.all(WS), archivedKeys.all(WS)]);
    expect(keysAffectedByDocRestore(WS)).toEqual(
      expect.arrayContaining([queryKeys.docs(WS), queryKeys.hierarchy(WS), queryKeys.searches(WS), archivedDocKeys.all(WS), archivedKeys.all(WS)]),
    );
  });
});

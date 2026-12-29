import { it, expect, describe } from 'vitest';

import { archivedKeys, keysAffectedByArchiveWrite } from './archive';
import { keysAffectedByBulkWrite } from './bulk';
import { queryKeys, keysAffectedByMoveWrite } from './index';
import { keysAffectedByPlanDecision, planKeys } from './plans';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLAN_ID = id(1);

describe('[web-api:plans] the plans in the API', () => {

  it('[web-api:plans] the keys: the plans and what archiving, moving and the bulk edit change, each one once', () => {
    const keys = keysAffectedByPlanDecision(WS);

    expect(planKeys.list(WS, 'pending')).toEqual(['workspace', WS, 'plans', 'list', { state: 'pending' }]);
    expect(planKeys.detail(WS, PLAN_ID)).toEqual(['workspace', WS, 'plans', 'detail', PLAN_ID]);
    expect(keys).toEqual(
      expect.arrayContaining([planKeys.all(WS), queryKeys.lists(WS), queryKeys.tasks(WS), queryKeys.myWorkAll(WS), queryKeys.searches(WS), queryKeys.hierarchy(WS), archivedKeys.all(WS)]),
    );
    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(keys.length);
  });
});

describe('[web-api:plans-pending-count] the sidebar pending count', () => {

  it('[web-api:plans-pending-count] the count key sits inside planKeys.all (the decision re-reads it) and is different from the others', () => {
    const count = planKeys.pendingCount(WS);
    expect(count.slice(0, planKeys.all(WS).length)).toEqual(planKeys.all(WS));
    expect(count).not.toEqual(planKeys.list(WS, 'pending'));
    expect(count).not.toEqual(planKeys.detail(WS, PLAN_ID));
    expect(keysAffectedByPlanDecision(WS)).toContainEqual(planKeys.all(WS));
  });
});

describe('[web-api:plans-batch-keys] what a decision re-reads', () => {
  it('[web-api:plans-batch-keys] brings every key of the bulk edit (including the tag and field catalogs), of archiving and of moving, without repeating', () => {
    const keys = keysAffectedByPlanDecision(WS).map((key) => JSON.stringify(key));
    const wanted = [planKeys.all(WS), ...keysAffectedByBulkWrite(WS), ...keysAffectedByArchiveWrite(WS), ...keysAffectedByMoveWrite(WS)].map((key) => JSON.stringify(key));

    for (const key of wanted) expect(keys).toContain(key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(wanted).size).toBe(keys.length);
    const onlyInBulk = keysAffectedByBulkWrite(WS).filter((key) => ![...keysAffectedByArchiveWrite(WS), ...keysAffectedByMoveWrite(WS)].some((other) => JSON.stringify(other) === JSON.stringify(key)));
    expect(onlyInBulk.length).toBeGreaterThan(0);
    for (const key of onlyInBulk) expect(keys).toContain(JSON.stringify(key));
  });
});

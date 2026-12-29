import { describe, expect, it } from 'vitest';

import { periodRedirect } from './connection-routes';

describe('[web:connections-routes] the page of a period checks the connection of the address', () => {
  it('[web:connections-routes] when the connection of the address owns the period, the page stays', () => {
    expect(periodRedirect('c1', 'p1', 'c1')).toBeNull();
  });

  it('[web:connections-routes] when another connection owns the period, it leads to the address of the period inside that one', () => {
    expect(periodRedirect('c1', 'p1', 'c2')).toEqual({
      to: '/settings/connections/$connectionId/periods/$periodId',
      params: { connectionId: 'c2', periodId: 'p1' },
    });
  });

  it('[web:connections-routes] when no connection owns the period, it leads to the list', () => {
    expect(periodRedirect('c1', 'p1', null)).toEqual({ to: '/settings/connections' });
  });
});

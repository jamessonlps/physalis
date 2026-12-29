import { it, expect, describe } from 'vitest';
import { ListWorkPeriodsOutput, SESSION_WRITE_OPERATIONS } from '@physalis/contracts';

import { UNKNOWN_ACTOR_NAME } from '../presenters/activity';
import { SESSION_WRITE_OPERATIONS as UI_WRITE_OPERATIONS } from '@physalis/ui';
import { firstPageOnly, hasOpenSession, nextPeriodsPageOf, toAgentSession, toAgentSessions, type SessionContext } from './agent-sessions';

const CLAUDE = '00000000-0000-4000-8000-0000000000f2';
const ME_USER = '00000000-0000-4000-8000-0000000000e1';
const OTHER_USER = '00000000-0000-4000-8000-0000000000e2';
const CONNECTION = '00000000-0000-4000-8000-0000000000a1';
const SESSION = '00000000-0000-4000-8000-000000000301';
const OLDER = '00000000-0000-4000-8000-000000000302';
const YOU = { id: '00000000-0000-4000-8000-0000000000f1', name: 'John Doe', kind: 'human', isCurrentUser: true } as const;
const CONTEXT: SessionContext = { self: { userId: ME_USER, actor: YOU } };

const OUTPUT = ListWorkPeriodsOutput.parse({
  items: [
    {
      id: SESSION,
      connectionId: CONNECTION,
      name: 'Claude Code on the laptop',
      agent: { id: CLAUDE, name: 'Claude Code on the laptop' },
      authorizedByUserId: ME_USER,
      state: 'open',
      startedAt: '2026-11-09T14:00:00.000Z',
      lastWriteAt: '2026-11-09T14:20:00.000Z',
      endedAt: null,
      totals: [
        { operation: 'create_task', count: 3 },
        { operation: 'add_comment', count: 1 },
      ],
    },
    {
      id: OLDER,
      connectionId: CONNECTION,
      name: 'Claude Code',
      agent: { id: CLAUDE, name: 'Claude Code on the laptop' },
      authorizedByUserId: OTHER_USER,
      state: 'closed',
      startedAt: '2026-11-08T10:00:00.000Z',
      lastWriteAt: '2026-11-08T10:41:00.000Z',
      endedAt: '2026-11-08T11:11:00.000Z',
      totals: [],
    },
  ],
  nextCursor: 'next',
});

describe('[web:connections] a work period as the screens show it', () => {
  it('[web:connections] the period keeps the connection name of when it opened, the agent as agent, the state and the three dates', () => {
    const [open] = OUTPUT.items;
    if (!open) throw new Error('missing period');
    expect(toAgentSession(open, CONTEXT)).toEqual({
      id: SESSION,
      name: 'Claude Code on the laptop',
      agent: { id: CLAUDE, name: 'Claude Code on the laptop', kind: 'agent' },
      authorizedBy: YOU,
      state: 'open',
      startedAt: '2026-11-09T14:00:00.000Z',
      lastWriteAt: '2026-11-09T14:20:00.000Z',
      endedAt: null,
      connectionId: CONNECTION,
      totals: [
        { operation: 'create_task', count: 3 },
        { operation: 'add_comment', count: 1 },
      ],
    });
  });

  it('[web:connections] the list keeps the API order; who created another connection, or without /me, is an unknown person', () => {
    const periods = toAgentSessions([OUTPUT], CONTEXT);
    expect(periods.map((period) => [period.id, period.state, period.endedAt])).toEqual([
      [SESSION, 'open', null],
      [OLDER, 'closed', '2026-11-08T11:11:00.000Z'],
    ]);
    expect(periods[1]?.authorizedBy.name).toBe(UNKNOWN_ACTOR_NAME);
    expect(toAgentSessions([OUTPUT], { self: null })[0]?.authorizedBy.name).toBe(UNKNOWN_ACTOR_NAME);
  });

  it('[web:connections] the periods are only reread while one is open', () => {
    expect(hasOpenSession(OUTPUT.items)).toBe(true);
    expect(hasOpenSession(OUTPUT.items.slice(1))).toBe(false);
    expect(hasOpenSession(undefined)).toBe(false);
  });
});

describe('[web:work-periods-pages] the pages of periods joined into one list', () => {
  const NEXT = '00000000-0000-4000-8000-000000000303';
  const LAST = ListWorkPeriodsOutput.parse({
    items: [
      { ...OUTPUT.items[1], id: NEXT, startedAt: '2026-11-07T10:00:00.000Z', totals: [{ operation: 'update_task', count: 2 }] },
    ],
    nextCursor: null,
  });

  it('[web:work-periods-pages] the periods of the pages come one after the other, without repeating one that came in two pages', () => {
    const repeated = ListWorkPeriodsOutput.parse({ items: [OUTPUT.items[1], ...LAST.items], nextCursor: null });

    expect(toAgentSessions([OUTPUT, repeated], CONTEXT).map((period) => period.id)).toEqual([SESSION, OLDER, NEXT]);
    expect(toAgentSessions([], CONTEXT)).toEqual([]);
    expect(toAgentSessions([OUTPUT, LAST], CONTEXT)[2]?.totals).toEqual([{ operation: 'update_task', count: 2 }]);
  });

  it('[web:work-periods-pages] "Load more" goes on with the cursor of the page and ends on the last one, which has none', () => {
    expect(nextPeriodsPageOf(OUTPUT)).toBe('next');
    expect(nextPeriodsPageOf(LAST)).toBeNull();
  });

  it('[web:work-periods-pages] the period carries the connection of the address, so the page of a period does not look for it among the connections', () => {
    expect(toAgentSessions([OUTPUT, LAST], CONTEXT).map((period) => period.connectionId)).toEqual([CONNECTION, CONNECTION, CONNECTION]);
  });

  it('[web:work-periods-pages] after an undo only the first page is kept; what is not a list of pages stays as it came', () => {
    const pages = { pages: [OUTPUT, LAST], pageParams: [null, 'next'] };

    expect(firstPageOnly(pages)).toEqual({ pages: [OUTPUT], pageParams: [null] });
    for (const other of [undefined, null, 'x', { pages: [OUTPUT] }, { pageParams: [null] }, { pages: 'x', pageParams: [] }, { pages: [], pageParams: 'x' }]) {
      expect(firstPageOnly(other)).toBe(other);
    }
  });

  it('[web:work-periods-pages] the interface counts the same operations as the contract, in the same order, so a new one is not left without a group', () => {
    expect([...UI_WRITE_OPERATIONS]).toEqual([...SESSION_WRITE_OPERATIONS]);
  });
});

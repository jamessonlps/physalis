import { describe, expect, it } from 'vitest';
import { conflict } from '@physalis/contracts';
import { DomainFailure } from './errors.ts';
import { neighborGap, planPlacement } from './neighbors.ts';
import {
  compareManualOrder,
  comparePositioned,
  comparePositions,
  keyBetween,
  planRebalance,
  planRebalanceInOrder,
  POSITION_MAX_LENGTH,
  positionAfter,
  positionBetween,
  type PositionUpdate,
  type RankedTask,
} from './position.ts';

function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

describe('fractional position', () => {
  it('the first task of the list or of the parent is "a0"', () => {
    expect(positionAfter(null)).toBe('a0');
  });

  it('each new position is greater, by bytes, than the last one, even after many', () => {
    let last: string | null = null;
    const positions: string[] = [];
    for (let index = 0; index < 200; index += 1) {
      const next = positionAfter(last);
      positions.push(next);
      last = next;
    }

    expect(new Set(positions).size).toBe(200);
    expect([...positions].sort(byBytes)).toEqual(positions);
  });

  it('continues after a position that came from outside (inserted between two)', () => {
    expect(byBytes(positionAfter('a0V'), 'a0V')).toBe(1);
  });
});

describe('[core:key-between-neighbors] key between the effective neighbours', () => {
  it('[core:key-between-neighbors] at the ends: with no neighbours it is "a0"; before the first it goes below it; after the last, above', () => {
    expect(keyBetween(null, null)).toBe('a0');
    const beforeFirst = keyBetween(null, 'a0');
    const afterLast = keyBetween('a5', null);
    expect(beforeFirst).not.toBeNull();
    expect(afterLast).not.toBeNull();
    expect(byBytes(String(beforeFirst), 'a0')).toBe(-1);
    expect(byBytes(String(afterLast), 'a5')).toBe(1);
  });

  it('[core:key-between-neighbors] in the middle, the key stays strictly between the two by bytes, even in gaps that keep getting smaller', () => {
    let lower = 'a0';
    const upper = 'a1';
    for (let index = 0; index < 50; index += 1) {
      const key = keyBetween(lower, upper);
      expect(key).not.toBeNull();
      expect(byBytes(lower, String(key))).toBe(-1);
      expect(byBytes(String(key), upper)).toBe(-1);
      lower = String(key);
    }
  });

  it('[core:key-between-neighbors] uppercase comes before lowercase by bytes: the key follows the "C" collation, not dictionary order', () => {
    const key = keyBetween('a0', 'aZ');
    expect(key).not.toBeNull();
    expect([String(key), 'aZ', 'a0'].sort(byBytes)).toEqual(['a0', String(key), 'aZ']);
    expect(comparePositions('aZ', 'ab')).toBe(-1);
    expect(comparePositions('ab', 'aZ')).toBe(1);
    expect(comparePositions('a0', 'a0')).toBe(0);
  });

  it('[core:key-between-neighbors] neighbours with the same position or inverted ask for rebalancing (null), without swapping the order on their own', () => {
    expect(keyBetween('a0', 'a0')).toBeNull();
    expect(keyBetween('a2', 'a1')).toBeNull();
  });

  it('[core:key-between-neighbors] a neighbour that is not a valid fractional key (raw row, import) asks for rebalancing', () => {
    for (const [lower, upper] of [
      ['a00', null],
      [null, 'zz'],
      ['!', 'a0'],
    ] as const) {
      expect(keyBetween(lower, upper)).toBeNull();
    }
  });

  it('[core:key-between-neighbors] at the end of the siblings (with no neighbour above), the key comes after the largest position; if it is invalid, it asks for rebalancing (create_task rebalances)', () => {
    expect(keyBetween(null, null)).toBe('a0');
    expect(keyBetween('a1', null)).toBe('a2');
    expect(keyBetween('Zz', null)).toBe('a0');
    for (const last of ['~~', '!!', 'a00', 'a']) expect(keyBetween(last, null)).toBeNull();
  });

  it('[core:key-between-neighbors] a new key above the maximum size asks for rebalancing; up to the maximum, it is accepted', () => {
    const long = `a0${'V'.repeat(POSITION_MAX_LENGTH - 3)}`;
    const atLimit = keyBetween(long, `${long}V`);
    expect(atLimit).toHaveLength(POSITION_MAX_LENGTH);
    const tooLong = `a0${'V'.repeat(POSITION_MAX_LENGTH - 2)}`;
    expect(keyBetween(tooLong, `${tooLong}1`)).toBeNull();
  });

  it('[core:key-between-neighbors] positionBetween computes between valid keys and rejects equal neighbours (program failure, not from the request)', () => {
    expect(positionBetween('a0', 'a1')).toBe('a0V');
    expect(positionBetween(null, null)).toBe('a0');
    expect(() => positionBetween('a1', 'a1')).toThrow();
  });
});

const STATUS_A = '019a0000-0000-7000-8000-00000000000a';
const STATUS_B = '019a0000-0000-7000-8000-00000000000b';
const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function applied(siblings: readonly RankedTask[], plan: readonly PositionUpdate[]): RankedTask[] {
  const next = new Map(plan.map((update) => [update.id, update.position]));
  return siblings.map((task) => ({ ...task, position: next.get(task.id) ?? task.position }));
}

describe('[core:rebalance-preserving-order] rebalancing plan for the siblings', () => {
  const siblings: RankedTask[] = [
    { id: id(5), statusId: STATUS_B, position: 'a0' },
    { id: id(1), statusId: STATUS_A, position: 'a0' },
    { id: id(3), statusId: STATUS_A, position: 'Zz' },
    { id: id(2), statusId: STATUS_A, position: 'a0' },
    { id: id(4), statusId: STATUS_A, position: `a0${'V'.repeat(70)}` },
    { id: id(6), statusId: STATUS_B, position: 'a0' },
    { id: id(7), statusId: STATUS_B, position: '!!' },
  ];

  it('[core:rebalance-preserving-order] the manual order (status, position by bytes, id) stays the same and the keys stay strictly increasing and distinct', () => {
    const before = [...siblings].sort(compareManualOrder).map((task) => task.id);
    const after = applied(siblings, planRebalance(siblings));

    expect([...after].sort(compareManualOrder).map((task) => task.id)).toEqual(before);
    expect(before).toEqual([id(3), id(1), id(2), id(4), id(7), id(5), id(6)]);
    const ordered = [...after].sort(compareManualOrder).map((task) => task.position);
    for (let index = 1; index < ordered.length; index += 1) {
      expect(byBytes(String(ordered[index - 1]), String(ordered[index]))).toBe(-1);
    }
    expect(after.map((task) => task.statusId)).toEqual(siblings.map((task) => task.statusId));
  });

  it('[core:rebalance-preserving-order] the new keys are short and valid: it is possible to insert between any two without a new rebalancing', () => {
    const many: RankedTask[] = Array.from({ length: 500 }, (_, index) => ({ id: id(index + 1), statusId: STATUS_A, position: 'a0' }));
    const after = [...applied(many, planRebalance(many))].sort(compareManualOrder);

    expect(after.map((task) => task.id)).toEqual(many.map((task) => task.id));
    for (const task of after) expect(task.position.length).toBeLessThanOrEqual(3);
    for (let index = 1; index < after.length; index += 1) {
      expect(keyBetween(String(after[index - 1]?.position), String(after[index]?.position))).not.toBeNull();
    }
  });

  it('[core:rebalance-preserving-order] only siblings whose position changes enter the plan; with no siblings, the plan is empty', () => {
    const settled: RankedTask[] = [
      { id: id(1), statusId: STATUS_A, position: 'a0' },
      { id: id(2), statusId: STATUS_A, position: 'a1' },
      { id: id(3), statusId: STATUS_A, position: 'a1' },
    ];
    expect(planRebalance(settled)).toEqual([{ id: id(3), position: 'a2' }]);
    expect(planRebalance([])).toEqual([]);
  });

  it('[core:rebalance-preserving-order] the comparison breaks ties by id and only a task ties with itself', () => {
    const task = { id: id(1), statusId: STATUS_A, position: 'a0' };
    expect(compareManualOrder(task, { ...task })).toBe(0);
    expect(compareManualOrder(task, { ...task, id: id(2) })).toBe(-1);
    expect(compareManualOrder({ ...task, statusId: STATUS_B }, task)).toBe(1);
  });
});

const MIGRATION_FIRST_62 = [
  'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9',
  'aA', 'aB', 'aC', 'aD', 'aE', 'aF', 'aG', 'aH', 'aI', 'aJ', 'aK', 'aL', 'aM', 'aN', 'aO', 'aP', 'aQ', 'aR', 'aS', 'aT', 'aU', 'aV', 'aW', 'aX', 'aY', 'aZ',
  'aa', 'ab', 'ac', 'ad', 'ae', 'af', 'ag', 'ah', 'ai', 'aj', 'ak', 'al', 'am', 'an', 'ao', 'ap', 'aq', 'ar', 'as', 'at', 'au', 'av', 'aw', 'ax', 'ay', 'az',
];
const MIGRATION_AFTER_62 = { 62: 'b00', 63: 'b01', 3905: 'bzz', 3906: 'c000' } as const;

function orderOf(thunk: () => unknown): string | undefined {
  try {
    thunk();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'conflict') return error.error.reason;
  }
  return undefined;
}

describe('[core:move-structure-rules] the shared order of the structure', () => {
  it('[core:move-structure-rules] planRebalance generates exactly the table of keys of the migration, and a key fits between any two consecutive ones', () => {
    const many: RankedTask[] = Array.from({ length: 3907 }, (_, index) => ({ id: id(index + 1), statusId: STATUS_A, position: 'zz' }));
    const plan = planRebalance(many);
    const keys = [...applied(many, plan)].sort(compareManualOrder).map((task) => task.position);

    expect(keys.slice(0, 62)).toEqual(MIGRATION_FIRST_62);
    for (const [rank, key] of Object.entries(MIGRATION_AFTER_62)) expect(keys[Number(rank)]).toBe(key);
    for (let index = 1; index < keys.length; index += 1) {
      expect(keyBetween(String(keys[index - 1]), String(keys[index]))).not.toBeNull();
    }
  });

  it('[core:move-structure-rules] the generic rebalancing keeps the order of the comparator, with repeated keys, and the tasks keep the order by status', () => {
    const items = [
      { id: id(3), position: 'a0' },
      { id: id(1), position: 'a0' },
      { id: id(2), position: '!!' },
      { id: id(4), position: 'a0' },
    ];
    const before = [...items].sort(comparePositioned).map((item) => item.id);
    expect(before).toEqual([id(2), id(1), id(3), id(4)]);
    const updates = planRebalanceInOrder(items, comparePositioned);
    const after = items.map((item) => ({ ...item, position: updates.find((update) => update.id === item.id)?.position ?? item.position }));
    expect([...after].sort(comparePositioned).map((item) => item.id)).toEqual(before);
    expect(new Set(after.map((item) => item.position)).size).toBe(4);
    const single = { id: id(1), position: 'a0' };
    expect(comparePositioned(single, { ...single })).toBe(0);

    const tasks: RankedTask[] = [
      { id: id(9), statusId: STATUS_B, position: '!!' },
      { id: id(8), statusId: STATUS_A, position: 'a0' },
    ];
    expect(planRebalance(tasks)).toEqual(planRebalanceInOrder(tasks, compareManualOrder));
    expect([...applied(tasks, planRebalance(tasks))].sort(compareManualOrder).map((task) => task.id)).toEqual([id(8), id(9)]);
  });

  it('[core:move-structure-rules] keyBetween gives null for the four causes: equal keys, inverted, an invalid key and a key above the limit', () => {
    expect(keyBetween('a1', 'a1')).toBeNull();
    expect(keyBetween('a2', 'a1')).toBeNull();
    expect(keyBetween('a0', 'folder')).toBeNull();
    expect(keyBetween(`a0${'V'.repeat(POSITION_MAX_LENGTH)}`, `a0${'V'.repeat(POSITION_MAX_LENGTH)}W`)).toBeNull();
    expect(keyBetween('a0', 'a1')).not.toBeNull();
  });

  it('[core:move-structure-rules] the neighbor rule: before puts the item right after it, only after right before it, neither at the end', () => {
    const column = [
      { id: id(1), position: 'a0' },
      { id: id(2), position: 'a1' },
      { id: id(3), position: 'a2' },
    ];
    expect(neighborGap(column, { before: id(1), after: null })).toBe(1);
    expect(neighborGap(column, { before: null, after: id(1) })).toBe(0);
    expect(neighborGap(column, { before: null, after: null })).toBe(3);
    expect(neighborGap(column, { before: id(1), after: id(3) })).toBe(1);
    expect(orderOf(() => neighborGap(column, { before: id(3), after: id(1) }))).toBe(conflict('order').reason);
    expect(orderOf(() => neighborGap(column, { before: id(9), after: null }))).toBe('order');
    expect(orderOf(() => neighborGap(column, { before: id(1), after: id(9) }))).toBe('order');
    expect(orderOf(() => neighborGap(column, { before: null, after: id(9) }))).toBe('order');

    expect(planPlacement(column, id(1), { before: id(2), after: id(3) })).toEqual({ unchanged: false, lower: column[1], upper: column[2] });
    expect(planPlacement(column, id(2), { before: id(1), after: id(3) })).toMatchObject({ unchanged: true });
    expect(planPlacement(column, id(7), { before: null, after: null })).toEqual({ unchanged: false, lower: column[2], upper: null });
  });
});

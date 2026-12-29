import { generateKeyBetween } from 'fractional-indexing';

export const POSITION_MAX_LENGTH = 64;

export function positionAfter(last: string | null): string {
  return generateKeyBetween(last, null);
}

export function comparePositions(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function keyBetween(lower: string | null, upper: string | null): string | null {
  if (lower !== null && upper !== null && comparePositions(lower, upper) >= 0) return null;
  let key: string;
  try {
    key = generateKeyBetween(lower, upper);
  } catch {
    return null;
  }
  return key.length > POSITION_MAX_LENGTH ? null : key;
}

export function positionBetween(lower: string | null, upper: string | null): string {
  return generateKeyBetween(lower, upper);
}

export interface RankedTask {
  readonly id: string;
  readonly statusId: string;
  readonly position: string;
}

export interface PositionUpdate {
  readonly id: string;
  readonly position: string;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function compareManualOrder(a: RankedTask, b: RankedTask): number {
  const byStatus = compareText(a.statusId, b.statusId);
  if (byStatus !== 0) return byStatus;
  const byPosition = comparePositions(a.position, b.position);
  if (byPosition !== 0) return byPosition;
  return compareText(a.id, b.id);
}

export interface Positioned {
  readonly id: string;
  readonly position: string;
}

export function comparePositioned(a: Positioned, b: Positioned): number {
  const byPosition = comparePositions(a.position, b.position);
  if (byPosition !== 0) return byPosition;
  return compareText(a.id, b.id);
}

export function planRebalanceInOrder<T extends Positioned>(siblings: readonly T[], compare: (a: T, b: T) => number): PositionUpdate[] {
  let previous: string | null = null;
  const updates: PositionUpdate[] = [];
  for (const sibling of [...siblings].sort(compare)) {
    const position = positionAfter(previous);
    previous = position;
    if (position !== sibling.position) updates.push({ id: sibling.id, position });
  }
  return updates;
}

export function planRebalance(siblings: readonly RankedTask[]): PositionUpdate[] {
  return planRebalanceInOrder(siblings, compareManualOrder);
}

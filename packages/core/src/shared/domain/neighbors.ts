import { conflict } from '@physalis/contracts';
import { DomainFailure } from './errors.ts';
import type { Positioned } from './position.ts';

export interface NeighborPair {
  readonly before: string | null;
  readonly after: string | null;
}

function indexIn(column: readonly { readonly id: string }[], id: string): number {
  const index = column.findIndex((item) => item.id === id);
  if (index < 0) throw new DomainFailure(conflict('order'));
  return index;
}

export function neighborGap(column: readonly { readonly id: string }[], request: NeighborPair): number {
  if (request.before !== null) {
    const before = indexIn(column, request.before);
    if (request.after !== null && indexIn(column, request.after) < before) throw new DomainFailure(conflict('order'));
    return before + 1;
  }
  if (request.after !== null) return indexIn(column, request.after);
  return column.length;
}

export interface NeighborPlacement {
  readonly unchanged: boolean;
  readonly lower: Positioned | null;
  readonly upper: Positioned | null;
}

export function planPlacement(column: readonly Positioned[], id: string, request: NeighborPair): NeighborPlacement {
  const others = column.filter((item) => item.id !== id);
  const gap = neighborGap(others, request);
  const current = column.findIndex((item) => item.id === id);
  return { unchanged: current === gap, lower: others[gap - 1] ?? null, upper: others[gap] ?? null };
}

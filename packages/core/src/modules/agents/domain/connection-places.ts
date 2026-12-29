import type { AgentRoot } from '@physalis/contracts';
import { rootContains, type TargetChain } from '../../../shared/domain/index.ts';

export interface LocatedRoot {
  readonly root: AgentRoot;
  readonly chain: TargetChain;
}

function covers(outer: LocatedRoot, inner: LocatedRoot): boolean {
  return rootContains(outer.root, inner.chain);
}

export function canonicalRoots(roots: readonly LocatedRoot[]): AgentRoot[] {
  return roots
    .filter((candidate, index) =>
      roots.every((other, otherIndex) => {
        if (otherIndex === index || !covers(other, candidate)) return true;
        return covers(candidate, other) && otherIndex > index;
      }),
    )
    .map((located) => located.root);
}

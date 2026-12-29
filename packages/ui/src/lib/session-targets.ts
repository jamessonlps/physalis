import type { PathSegment, SessionTarget, SessionTargetPath } from '#lib/domain';

export function targetCovers(target: SessionTarget, path: readonly PathSegment[]): boolean {
  if (target.kind === 'workspace') return true;
  return path.some((segment) => segment.kind === target.kind && segment.id === target.id);
}

export function coveredByAny(chosen: readonly SessionTargetPath[], path: readonly PathSegment[]): boolean {
  return chosen.some((destination) => targetCovers(destination.target, path));
}

export function addTarget(chosen: readonly SessionTargetPath[], next: SessionTargetPath): SessionTargetPath[] {
  if (next.target.kind !== 'workspace' && coveredByAny(chosen, next.path)) return [...chosen];
  return [...chosen.filter((destination) => !(destination.target.kind !== 'workspace' && targetCovers(next.target, destination.path))), next];
}

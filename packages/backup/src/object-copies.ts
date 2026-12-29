import { isObjectCopyName, objectCopyName } from './names.ts';

export function selectUnreferencedObjectCopies(listedNames: readonly string[], referencedKeys: Iterable<string>): string[] {
  const referenced = new Set<string>();
  for (const key of referencedKeys) referenced.add(objectCopyName(key));
  const doomed = new Set<string>();
  for (const name of listedNames) {
    if (isObjectCopyName(name) && !referenced.has(name)) doomed.add(name);
  }
  return [...doomed];
}

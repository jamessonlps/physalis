import { m } from '@physalis/i18n';

export const PATH_SEPARATOR = ' › ';

export function joinPath(names: readonly string[]): string {
  return names.join(PATH_SEPARATOR);
}

export function pathText(segments: readonly { name: string }[]): string {
  return joinPath(segments.map((segment) => segment.name));
}

export function parentPathText(segments: readonly { name: string }[]): string {
  return pathText(segments.slice(0, -1));
}

export function fromToText(from: readonly string[], to: readonly string[]): string {
  return m.activity.pathFromTo({ from: joinPath(from), to: joinPath(to) });
}

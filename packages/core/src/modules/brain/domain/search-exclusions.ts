export interface SplitQuery {
  readonly wanted: string;
  readonly excluded: readonly string[];
}

const QUOTED_OR_EXCLUDED = /"[^"]*"?|(?<!\S)-(?:"[^"]*"?|\S+)/gu;

export function splitExclusions(query: string): SplitQuery {
  const excluded: string[] = [];
  const wanted = query.replace(QUOTED_OR_EXCLUDED, (part) => {
    if (!part.startsWith('-')) return part;
    excluded.push(part.slice(1));
    return '';
  });
  return { wanted: wanted.trim(), excluded };
}

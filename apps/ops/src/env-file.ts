export function valueOf(content: string, name: string): string {
  const pattern = new RegExp(`^[ \\t]*${name}=(.*)$`, 'gm');
  const last = [...content.matchAll(pattern)].at(-1)?.[1] ?? '';
  return last.trim().replace(/^(["'])(.*)\1$/, '$2');
}

export interface EnvAssignment {
  readonly name: string;
  readonly value: string;
}

export function fillEnvValues(content: string, assignments: readonly EnvAssignment[], comment: readonly string[]): string {
  const lines = content.split('\n');
  const appended: string[] = [];
  for (const { name, value } of assignments) {
    const pattern = new RegExp(`^[ \\t]*${name}=`);
    const index = lines.findLastIndex((line) => pattern.test(line));
    if (index === -1) appended.push(`${name}=${value}`);
    else lines[index] = `${name}=${value}`;
  }
  const filled = lines.join('\n');
  if (appended.length === 0) return filled;
  const separator = filled === '' || filled.endsWith('\n') ? '' : '\n';
  return `${filled}${separator}${['', ...comment, ...appended, ''].join('\n')}`;
}

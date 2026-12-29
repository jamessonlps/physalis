export const REF_LINK_PREFIX = '#ref:';
export const TASK_REF_PATTERN = /\bTASK-\d+\b/g;
export const DOC_REF_PATTERN = /\b(?:TASK|DOC)-\d+\b/g;
const CODE_PATTERN = /(```[\s\S]*?```|`[^`\n]*`)/;

export function linkRefs(markdown: string, pattern: RegExp): string {
  return markdown
    .split(CODE_PATTERN)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(pattern, (ref) => `[${ref}](${REF_LINK_PREFIX}${ref})`)))
    .join('');
}

export function refTitleOf(titles: Readonly<Record<string, string>> | undefined, ref: string): string | undefined {
  const title = titles?.[ref]?.trim();
  return title === undefined || title === '' ? undefined : title;
}

export function refChipLabel(code: string, title: string | undefined): string {
  return title === undefined || title.trim() === '' ? code : `${code} · ${title.trim()}`;
}

export function openRefBy(
  onOpenTask: ((ref: string) => void) | undefined,
  onOpenDoc: ((ref: string) => void) | undefined,
): ((ref: string) => void) | undefined {
  if (!onOpenTask && !onOpenDoc) return undefined;
  return (ref) => {
    if (ref.startsWith('DOC-')) onOpenDoc?.(ref);
    else onOpenTask?.(ref);
  };
}

const EDIT_PATTERN = /\bchange\s+(TASK-[1-9]\d*)\s+to\s+(.+?)\s*[.!?]*\s*$/i;

export function editRequestOf(question: string): { ref: string; statusName: string } | null {
  const match = EDIT_PATTERN.exec(question);
  const ref = match?.[1];
  const statusName = match?.[2];
  if (ref === undefined || statusName === undefined) return null;
  return { ref: ref.toUpperCase(), statusName };
}

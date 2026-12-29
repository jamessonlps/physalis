import { MCP_ACTIVITY_VALUE_MAX, type ActivityChange, type McpActivityChange, type McpActivityDetail, type McpActivityEntry } from '@physalis/contracts';

export interface ActivityDraft {
  readonly at: McpActivityEntry['at'];
  readonly actor: McpActivityEntry['actor'];
  readonly operation: string;
  readonly changes: readonly ActivityChange[];
  readonly detail: McpActivityDetail | null;
  readonly sessionId: McpActivityEntry['sessionId'];
}

function clip<Value extends string | number | null>(value: Value, cap: number): { value: Value | string; cut: boolean; length: number | null } {
  if (typeof value !== 'string') return { value, cut: false, length: null };
  const points = Array.from(value);
  return points.length <= cap ? { value, cut: false, length: points.length } : { value: points.slice(0, cap).join(''), cut: true, length: points.length };
}

function clipDetail(detail: McpActivityDetail | null, cap: number): { detail: McpActivityDetail | null; cut: boolean } {
  if (detail === null) return { detail, cut: false };
  if (detail.kind === 'field') {
    const from = clip(detail.from, cap);
    const to = clip(detail.to, cap);
    return { detail: { ...detail, from: from.value, to: to.value }, cut: from.cut || to.cut };
  }
  if (detail.kind === 'checklist') {
    const title = clip(detail.title, cap);
    const text = clip(detail.text, cap);
    const previousTitle = clip(detail.previousTitle, cap);
    const previousText = clip(detail.previousText, cap);
    return {
      detail: { ...detail, title: title.value, text: text.value, previousTitle: previousTitle.value, previousText: previousText.value },
      cut: title.cut || text.cut || previousTitle.cut || previousText.cut,
    };
  }
  return { detail, cut: false };
}

export function clipEntry(entry: ActivityDraft, cap: number = MCP_ACTIVITY_VALUE_MAX): McpActivityEntry {
  const pieces = entry.changes.map((change) => ({ from: clip(change.from, cap), to: clip(change.to, cap), field: change.field }));
  const changes: McpActivityChange[] = pieces.map(({ field, from, to }) => ({ field, from: from.value, to: to.value, fromLength: from.length, toLength: to.length }));
  const cut = pieces.some(({ from, to }) => from.cut || to.cut);
  const clipped = clipDetail(entry.detail, cap);
  return {
    at: entry.at,
    actor: entry.actor,
    operation: entry.operation,
    changes,
    detail: clipped.detail,
    truncated: cut || clipped.cut,
    sessionId: entry.sessionId,
  };
}

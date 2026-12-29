import { m } from '@physalis/i18n';

import {
  DEPENDENCY_KINDS,
  MAX_ATTACHMENT_BYTES,
  type Attachment,
  type DependencyKind,
  type DocEditor,
  type ImportedNote,
  type ObsidianImport,
  type TaskDependency,
} from '#lib/domain';
import { formatNumber } from '#lib/format';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${formatNumber(Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${formatNumber(Math.round(megabytes * 10) / 10)} MB`;
}

export type AttachmentKind = 'image' | 'pdf' | 'text' | 'archive' | 'other';

export function attachmentKind(mime: string, name = ''): AttachmentKind {
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf' || name.toLowerCase().endsWith('.pdf')) return 'pdf';
  if (mime.startsWith('text/') || mime === 'application/json' || name.toLowerCase().endsWith('.md')) return 'text';
  if (/zip|compressed|tar|rar|7z/.test(mime)) return 'archive';
  return 'other';
}

export function hasPreview(attachment: Attachment): boolean {
  const kind = attachmentKind(attachment.mime, attachment.name);
  return attachment.status === 'ready' && attachment.previewUrl !== null && (kind === 'image' || kind === 'pdf');
}

export function attachmentProblem(file: { name: string; size: number }): string | null {
  if (file.size === 0) return m.shell.fileEmpty({ name: file.name });
  if (file.size > MAX_ATTACHMENT_BYTES) return m.shell.fileTooLarge({ name: file.name });
  return null;
}

export function groupDependencies(items: readonly TaskDependency[]): { kind: DependencyKind; items: TaskDependency[] }[] {
  return DEPENDENCY_KINDS.map((kind) => ({ kind, items: items.filter((item) => item.kind === kind) }));
}

export function openBlockers(items: readonly TaskDependency[]): TaskDependency[] {
  return items.filter((item) => item.kind === 'blocked-by' && item.task.status.group !== 'closed');
}

export function openBlocked(items: readonly TaskDependency[]): TaskDependency[] {
  return items.filter((item) => item.kind === 'blocks' && item.task.status.group !== 'closed');
}

export function canLink(ref: string, own: string, kind: DependencyKind, items: readonly TaskDependency[]): string | null {
  if (ref === own) return m.shell.linkSelf;
  if (items.some((item) => item.task.ref === ref && item.kind === kind)) return m.shell.linkDuplicate;
  const opposite: DependencyKind | null = kind === 'blocks' ? 'blocked-by' : kind === 'blocked-by' ? 'blocks' : null;
  if (opposite !== null && items.some((item) => item.task.ref === ref && item.kind === opposite)) {
    return m.shell.linkOpposite;
  }
  return null;
}

export function excerptOf(markdown: string, limit = 160): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (_match, target: string, label: string) => (label === '' ? target : label))
    .replace(/^\s*(?:#{1,6}|[-*+]|>|\d+\.)\s+/gm, '')
    .replace(/[*_`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length <= limit ? plain : `${plain.slice(0, limit).trimEnd()}…`;
}

export function countWords(markdown: string): number {
  const plain = excerptOf(markdown, Number.MAX_SAFE_INTEGER);
  return plain === '' ? 0 : plain.split(/\s+/).length;
}

export function readingMinutes(words: number): number {
  return Math.max(1, Math.round(words / 200));
}

export function uniqueEditors(editors: readonly DocEditor[]): DocEditor[] {
  return editors.filter((editor, index) => editors.findIndex((other) => other.actor.id === editor.actor.id) === index);
}

export function agentEditors(editors: readonly DocEditor[]): DocEditor[] {
  return uniqueEditors(editors).filter((editor) => editor.actor.kind === 'agent');
}

export interface ImportProgress {
  total: number;
  done: number;
  imported: number;
  failed: number;
  percent: number;
  running: boolean;
}

export function importProgress(job: ObsidianImport): ImportProgress {
  const imported = job.notes.filter((note) => note.status === 'imported').length;
  const failed = job.notes.length - imported;
  const done = job.notes.length;
  const total = Math.max(job.total, done);
  return {
    total,
    done,
    imported,
    failed,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    running: job.finishedAt === null,
  };
}

export function failedNotes(job: ObsidianImport): ImportedNote[] {
  return job.notes.filter((note) => note.status === 'failed');
}

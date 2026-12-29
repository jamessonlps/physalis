import type { RunDetails } from '../outcome.ts';

const count = new Intl.NumberFormat('en-US');

function detail(details: RunDetails, name: string): number {
  const value = details[name];
  return typeof value === 'number' ? value : 0;
}

export function backupObjectsText(details: RunDetails): string {
  if (typeof details['objects_copied'] !== 'number') return '';
  const copied = detail(details, 'objects_copied');
  const reused = detail(details, 'objects_reused');
  const missing = detail(details, 'objects_missing');
  const base = `Attachments: ${count.format(copied)} ${copied === 1 ? 'copy made' : 'copies made'}, ${count.format(reused)} ${reused === 1 ? 'was' : 'were'} already in the destination.`;
  return missing === 0 ? base : `${base} ${count.format(missing)} without an object at the origin.`;
}

export function drillObjectsText(opened: number, total: number): string {
  return `Attachments opened: ${count.format(opened)} of ${count.format(total)}.`;
}

export function recoverObjectsLines(restored: number, missing: number): string[] {
  const lines = [`Attachments restored: ${count.format(restored)}.`];
  if (missing === 1) lines.push('Warning: 1 attachment in the database has no copy in this backup; downloading it will fail.');
  if (missing > 1) lines.push(`Warning: ${count.format(missing)} attachments in the database have no copy in this backup; downloading them will fail.`);
  return lines;
}

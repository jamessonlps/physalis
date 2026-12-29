import type { HierarchyOutput, ImportJobOutput, ImportNoteOutput } from '@physalis/contracts';
import type { ObsidianImport, ImportedNote, UnresolvedLink } from '@physalis/ui';

import { IMPORT_ERROR_TEXT } from '../presenters/imports';
import { pathText } from '../presenters/paths';
import { pathOfNode } from './hierarchy';

function locationText(hierarchy: HierarchyOutput, location: { kind: 'space' | 'folder' | 'list'; id: string } | null): string | null {
  if (location === null) return null;
  const path = pathOfNode(hierarchy, location.kind, location.id);
  return path === null ? null : pathText(path);
}

export function toObsidianImport(job: ImportJobOutput, hierarchy: HierarchyOutput): ObsidianImport {
  const notes: ImportedNote[] = job.notes.map((note) => ({
    id: note.id,
    title: note.title,
    vaultPath: note.vaultPath,
    kind: note.kind,
    status: note.status,
    targetId: note.targetRef,
    location: locationText(hierarchy, note.location),
    tags: note.tags,
    unresolvedLinks: note.unresolvedLinkCount,
    error: note.status === 'failed' ? IMPORT_ERROR_TEXT[note.errorCode ?? 'other'] : null,
  }));
  const byId = new Map<string, ImportNoteOutput>(job.notes.map((note) => [note.id, note]));
  const unresolvedLinks: UnresolvedLink[] = job.unresolvedLinks.flatMap((link) => {
    const from = byId.get(link.fromNoteId);
    return from === undefined ? [] : [{ id: link.id, target: link.target, fromTitle: from.title, fromPath: from.vaultPath, suggestion: null }];
  });
  return {
    vault: job.vault,
    session: job.sessionName,
    agent: { id: job.agent.id, name: job.agent.name, kind: 'agent' },
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    total: job.total,
    notes,
    unresolvedLinks,
  };
}

import { attachmentKind, canLink, type DependencyKind, type HierarchyTarget } from '@physalis/ui';

import type { RestoreDocResult } from '../../../api/endpoints/archived-docs';
import { ATTACHED_ACTION, linkAction, REMOVED_ATTACHMENT_ACTION, REMOVED_LINK_ACTION } from '../../../api/presenters/activity';
import { pathText } from '../../../api/presenters/paths';
import { dependenciesOf } from '../selectors/task-detail';
import { locationSegments } from '../selectors/docs';
import { appendActivity, getState, mutate } from './store';
import type { AppState, AttachmentRecord, DocRecord, LinkRecord } from './types';

function takeId(current: AppState, prefix: string): [string, AppState] {
  return [`${prefix}-n${String(current.nextId)}`, { ...current, nextId: current.nextId + 1 }];
}

function noted(current: AppState, taskId: string, action: string, to: string | null): AppState {
  return appendActivity(current, {
    taskId,
    actorId: current.currentActorId,
    at: current.now,
    kind: 'content',
    changes: [],
    sessionId: null,
    relatedTaskId: null,
    note: { action, to },
  });
}

export function endPosition(state: AppState, place: HierarchyTarget): number {
  const docs = [...state.docs, ...state.archivedDocs.map((entry) => entry.doc), ...state.trashedDocs.map((entry) => entry.doc)];
  const here = docs.filter((doc) => doc.location.kind === place.kind && doc.location.id === place.id).map((doc) => doc.position);
  return here.length === 0 ? 0 : Math.max(...here) + 1;
}

export function createDoc(parent: HierarchyTarget, initial?: { title: string; contentMd: string }): string | null {
  const current = getState();
  const exists =
    parent.kind === 'space'
      ? current.spaces.some((item) => item.id === parent.id)
      : parent.kind === 'folder'
        ? current.folders.some((item) => item.id === parent.id)
        : current.lists.some((item) => item.id === parent.id);
  if (!exists) return null;
  let id = '';
  mutate((state) => {
    const [docId, next] = takeId(state, 'doc');
    id = docId;
    const doc: DocRecord = {
      id: docId,
      title: initial?.title ?? 'Untitled',
      location: parent,
      position: endPosition(next, parent),
      contentMd: initial?.contentMd ?? '',
      createdBy: state.currentActorId,
      createdAt: state.now,
      updatedBy: state.currentActorId,
      updatedAt: state.now,
      editors: [],
      source: null,
      tagIds: [],
    };
    return { ...next, docs: [...next.docs, doc] };
  });
  return id;
}

export function renameDoc(docId: string, title: string) {
  mutate((state) => ({
    ...state,
    docs: state.docs.map((doc) =>
      doc.id === docId ? { ...doc, title, updatedBy: state.currentActorId, updatedAt: state.now } : doc,
    ),
  }));
}

export function restoreArchivedDoc(ref: string): RestoreDocResult {
  const current = getState();
  const entry = current.archivedDocs.find((item) => item.doc.id === ref);
  if (!entry) return { ok: false, reason: 'not-found' };
  if (locationSegments(current, entry.doc.location).length === 0) return { ok: false, reason: 'location-archived' };
  mutate((state) => ({
    ...state,
    archivedDocs: state.archivedDocs.filter((item) => item.doc.id !== ref),
    docs: [...state.docs, { ...entry.doc, updatedBy: state.currentActorId, updatedAt: state.now }],
  }));
  return { ok: true, ref, revision: 2 };
}

export function addLink(taskId: string, kind: DependencyKind, otherRef: string): 'ok' | 'invalid' | 'missing' {
  const current = getState();
  const task = current.tasks[taskId];
  const other = Object.values(current.tasks).find((item) => item.ref === otherRef && !item.archived);
  if (!task || !other) return 'missing';
  if (canLink(other.ref, task.ref, kind, dependenciesOf(current, task)) !== null) return 'invalid';
  mutate((state) => {
    const [id, next] = takeId(state, 'lk');
    const link: LinkRecord =
      kind === 'blocked-by'
        ? { id, type: 'blocks', fromId: other.id, toId: task.id }
        : kind === 'blocks'
          ? { id, type: 'blocks', fromId: task.id, toId: other.id }
          : { id, type: 'related', fromId: task.id, toId: other.id };
    const verb = linkAction(kind === 'blocked-by' ? 'blocked_by' : kind);
    const reverse = linkAction(kind === 'blocked-by' ? 'blocks' : kind === 'blocks' ? 'blocked_by' : 'related');
    return noted(noted({ ...next, links: [...next.links, link] }, task.id, verb, other.ref), other.id, reverse, task.ref);
  });
  return 'ok';
}

export function removeLink(linkId: string) {
  mutate((state) => {
    const link = state.links.find((item) => item.id === linkId);
    if (!link) return state;
    const from = state.tasks[link.fromId];
    const to = state.tasks[link.toId];
    let next: AppState = { ...state, links: state.links.filter((item) => item.id !== linkId) };
    if (from && to) {
      next = noted(next, from.id, REMOVED_LINK_ACTION, to.ref);
      next = noted(next, to.id, REMOVED_LINK_ACTION, from.ref);
    }
    return next;
  });
}

const TICK_MS = 240;
const STEP = 14;
const FAIL_AT = 55;
const uploads = new Map<string, number>();
const retried = new Set<string>();

function patchAttachment(id: string, patch: Partial<AttachmentRecord>) {
  mutate((state) => ({
    ...state,
    attachments: state.attachments.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  }));
}

function stopUpload(id: string) {
  window.clearInterval(uploads.get(id));
  uploads.delete(id);
}

function runUpload(id: string) {
  stopUpload(id);
  uploads.set(
    id,
    window.setInterval(() => {
      const state = getState();
      const item = state.attachments.find((entry) => entry.id === id);
      if (!item || item.status !== 'uploading') {
        stopUpload(id);
        return;
      }
      const progress = Math.min(100, item.progress + STEP);
      const failing = state.simulation.uploadFails || (/fail/i.test(item.name) && !retried.has(id));
      if (failing && progress >= FAIL_AT) {
        stopUpload(id);
        patchAttachment(id, { status: 'failed', progress: FAIL_AT, error: 'The connection dropped during the upload.' });
        return;
      }
      if (progress >= 100) {
        stopUpload(id);
        mutate((current) => {
          const attachments = current.attachments.map((entry): AttachmentRecord => (entry.id === id ? { ...entry, status: 'ready', progress: 100 } : entry));
          const owner = item.owner;
          return owner.kind === 'task' ? noted({ ...current, attachments }, owner.id, ATTACHED_ACTION, item.name) : { ...current, attachments };
        });
        return;
      }
      patchAttachment(id, { progress });
    }, TICK_MS),
  );
}

export function startUploads(owner: AttachmentRecord['owner'], files: File[]) {
  mutate((state) => {
    let next = state;
    const created: AttachmentRecord[] = [];
    for (const file of files) {
      const [id, withId] = takeId(next, 'anx');
      next = withId;
      const kind = attachmentKind(file.type, file.name);
      created.push({
        id,
        owner,
        name: file.name,
        mime: file.type === '' ? 'application/octet-stream' : file.type,
        sizeBytes: file.size,
        status: 'uploading',
        progress: 0,
        error: null,
        uploadedBy: state.currentActorId,
        at: state.now,
        previewUrl: kind === 'image' || kind === 'pdf' ? URL.createObjectURL(file) : null,
      });
    }
    return { ...next, attachments: [...next.attachments, ...created] };
  });
  for (const item of getState().attachments) {
    if (item.status === 'uploading' && !uploads.has(item.id)) runUpload(item.id);
  }
}

export function retryUpload(id: string) {
  retried.add(id);
  patchAttachment(id, { status: 'uploading', progress: 0, error: null });
  runUpload(id);
}

export function removeAttachment(id: string) {
  stopUpload(id);
  const item = getState().attachments.find((entry) => entry.id === id);
  if (item?.previewUrl?.startsWith('blob:') === true) URL.revokeObjectURL(item.previewUrl);
  mutate((state) => {
    const removed = state.attachments.find((entry) => entry.id === id);
    const next = { ...state, attachments: state.attachments.filter((entry) => entry.id !== id) };
    return removed?.owner.kind === 'task' && removed.status === 'ready' ? noted(next, removed.owner.id, REMOVED_ATTACHMENT_ACTION, removed.name) : next;
  });
}

export function stopAllUploads() {
  for (const id of [...uploads.keys()]) stopUpload(id);
  retried.clear();
}

function placeFor(path: string): HierarchyTarget {
  if (path.startsWith('Studies/')) return { kind: 'folder', id: 'f-studies' };
  if (path.startsWith('Home/')) return { kind: 'folder', id: 'f-home' };
  if (path.startsWith('Journal/')) return { kind: 'space', id: 'sp-personal' };
  return { kind: 'list', id: 'ideas' };
}

export function retryImportNote(noteId: string): 'ok' | 'failed' {
  const job = getState().obsidianImport;
  const note = job?.notes.find((item) => item.id === noteId);
  if (!job || !note || note.status !== 'failed') return 'failed';
  if (note.error?.includes('limit') === true) return 'failed';
  mutate((state) => {
    const [docId, withId] = takeId(state, 'doc');
    const location = placeFor(note.vaultPath);
    const doc: DocRecord = {
      id: docId,
      title: note.title,
      location,
      position: endPosition(withId, location),
      contentMd: `# ${note.title}\n\nNote imported from ${note.vaultPath}.`,
      createdBy: job.agent.id,
      createdAt: state.now,
      updatedBy: job.agent.id,
      updatedAt: state.now,
      editors: [],
      source: { system: 'obsidian', vault: job.vault, path: note.vaultPath, importedAt: state.now },
      tagIds: [],
    };
    const where = pathText(locationSegments(withId, location));
    return {
      ...withId,
      docs: [...withId.docs, doc],
      obsidianImport: {
        ...job,
        notes: job.notes.map((item) =>
          item.id === noteId ? { ...item, status: 'imported' as const, targetId: docId, location: where, error: null } : item,
        ),
      },
    };
  });
  return 'ok';
}

export function retryFailedNotes(): { imported: number; failed: number } {
  const ids = (getState().obsidianImport?.notes ?? []).filter((note) => note.status === 'failed').map((note) => note.id);
  let imported = 0;
  for (const id of ids) if (retryImportNote(id) === 'ok') imported += 1;
  return { imported, failed: ids.length - imported };
}

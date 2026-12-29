import { REFERENCE_ORIGINS, type ItemLinkTarget, type ItemReferenceRow, type MentionOption, type ReferenceOrigin } from '@physalis/ui';

import { pathText } from '../../../api/presenters/paths';
import { normalize } from '../../normalize-text';
import { citedTargets, wikilinkKey } from '../engine/item-references';
import type { AppState, DocRecord, TaskRecord } from '../engine/types';
import { listOf, locationOf, statusOf, visibleTasks } from './base';
import { docByIdOrRef, docRefOf, locationSegments } from './docs';

export const REFERENCES_PAGE = 6;
export const CANDIDATES_PER_KIND = 20;

const UNTITLED_DOC = 'Untitled';

type Center = { kind: 'task'; task: TaskRecord } | { kind: 'doc'; doc: DocRecord };
type Node = Center;

function titleOfDoc(doc: DocRecord): string {
  return doc.title.trim() === '' ? UNTITLED_DOC : doc.title;
}

function nodeKey(node: Node): string {
  return node.kind === 'task' ? `task:${node.task.id}` : `doc:${node.doc.id}`;
}

function taskText(state: AppState, task: TaskRecord): string {
  const comments = state.comments.filter((comment) => comment.taskId === task.id).map((comment) => comment.bodyMd);
  return [task.descriptionMd, ...comments].join('\n\n');
}

function mentionEdges(state: AppState): { from: Node; to: Node }[] {
  const tasksByRef = new Map(visibleTasks(state).map((task) => [task.ref, task]));
  const docsByRef = new Map(state.docs.map((doc) => [docRefOf(doc), doc]));
  const docsByTitle = new Map(state.docs.map((doc) => [wikilinkKey(doc.title), doc]));
  const edges: { from: Node; to: Node }[] = [];
  const add = (from: Node, markdown: string) => {
    const cited = citedTargets(markdown);
    const targets: Node[] = [];
    for (const ref of cited.refs) {
      const task = tasksByRef.get(ref);
      const doc = docsByRef.get(ref);
      if (task) targets.push({ kind: 'task', task });
      else if (doc) targets.push({ kind: 'doc', doc });
    }
    for (const key of cited.wikilinks) {
      const doc = docsByTitle.get(key);
      if (doc) targets.push({ kind: 'doc', doc });
    }
    for (const to of targets) if (nodeKey(to) !== nodeKey(from)) edges.push({ from, to });
  };
  for (const task of visibleTasks(state)) add({ kind: 'task', task }, taskText(state, task));
  for (const doc of state.docs) add({ kind: 'doc', doc }, doc.contentMd);
  return edges;
}

function rowOf(state: AppState, node: Node, origins: ReferenceOrigin[], linkId: string | null): ItemReferenceRow {
  if (node.kind === 'task') {
    const { task } = node;
    return {
      kind: 'task',
      ref: task.ref,
      title: task.title,
      location: locationOf(state, task.listId),
      status: statusOf(listOf(state, task.listId), task.statusId),
      origins,
      linkId,
    };
  }
  return { kind: 'doc', ref: docRefOf(node.doc), title: titleOfDoc(node.doc), location: pathText(locationSegments(state, node.doc.location)), origins, linkId };
}

export function referencesOf(state: AppState, center: Center): ItemReferenceRow[] {
  const found = new Map<string, { node: Node; origins: Set<ReferenceOrigin>; linkId: string | null }>();
  const touch = (node: Node, origin: ReferenceOrigin, linkId: string | null = null) => {
    const entry = found.get(nodeKey(node)) ?? { node, origins: new Set<ReferenceOrigin>(), linkId: null };
    entry.origins.add(origin);
    if (linkId !== null) entry.linkId = linkId;
    found.set(nodeKey(node), entry);
  };
  for (const link of state.docLinks) {
    if (center.kind === 'task' && link.taskId === center.task.id) {
      const doc = state.docs.find((item) => item.id === link.docId);
      if (doc) touch({ kind: 'doc', doc }, 'linked', link.id);
    }
    if (center.kind === 'doc' && link.docId === center.doc.id) {
      const task = state.tasks[link.taskId];
      if (task && !task.archived) touch({ kind: 'task', task }, 'linked', link.id);
    }
  }
  const centerKey = nodeKey(center);
  for (const edge of mentionEdges(state)) {
    if (nodeKey(edge.from) === centerKey) touch(edge.to, 'mentions');
    if (nodeKey(edge.to) === centerKey) touch(edge.from, 'mentioned_by');
  }
  const updatedAt = (node: Node) => (node.kind === 'task' ? node.task.updatedAt : node.doc.updatedAt);
  return [...found.values()]
    .sort((a, b) => {
      const linked = Number(b.origins.has('linked')) - Number(a.origins.has('linked'));
      if (linked !== 0) return linked;
      const recent = updatedAt(b.node).localeCompare(updatedAt(a.node));
      return recent !== 0 ? recent : nodeKey(a.node).localeCompare(nodeKey(b.node));
    })
    .map((entry) => rowOf(state, entry.node, REFERENCE_ORIGINS.filter((origin) => entry.origins.has(origin)), entry.linkId));
}

export function taskDocRows(state: AppState, taskRef: string): { all: ItemReferenceRow[] } | null {
  const task = visibleTasks(state).find((item) => item.ref === taskRef);
  if (!task) return null;
  return { all: referencesOf(state, { kind: 'task', task }).filter((row) => row.kind === 'doc') };
}

export function docReferenceRows(state: AppState, docIdOrRef: string): { all: ItemReferenceRow[] } | null {
  const doc = docByIdOrRef(state, docIdOrRef);
  if (!doc) return null;
  return { all: referencesOf(state, { kind: 'doc', doc }) };
}

export function mentionCandidatesOf(
  state: AppState,
  query: string,
  kinds: readonly ('task' | 'doc')[],
): { options: MentionOption[]; targets: ItemLinkTarget[] } {
  const term = normalize(query.trim());
  const matches = (ref: string, title: string) => term !== '' && (ref.toLowerCase() === term || normalize(title).includes(term));
  const docs = kinds.includes('doc')
    ? [...state.docs]
        .filter((doc) => term === '' || matches(docRefOf(doc), doc.title))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, CANDIDATES_PER_KIND)
    : [];
  const tasks =
    kinds.includes('task') && term !== ''
      ? visibleTasks(state)
          .filter((task) => matches(task.ref, task.title))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, CANDIDATES_PER_KIND)
      : [];
  const nodes: Node[] = [...docs.map((doc): Node => ({ kind: 'doc', doc })), ...tasks.map((task): Node => ({ kind: 'task', task }))];
  nodes.sort((a, b) => (a.kind === 'task' ? a.task.updatedAt : a.doc.updatedAt) < (b.kind === 'task' ? b.task.updatedAt : b.doc.updatedAt) ? 1 : -1);
  const rows = nodes.map((node) => rowOf(state, node, [], null));
  return {
    options: rows.map((row) => ({ kind: row.kind, ref: row.ref, title: row.title, location: row.location })),
    targets: rows.map((row) => ({ kind: row.kind, ref: row.ref, title: row.title, location: row.location, ...(row.status ? { status: row.status } : {}) })),
  };
}

import { ChatHere } from '@physalis/contracts';

const LIST_PATH = /^\/lists\/([^/]+)(?:\/board)?\/?$/;

const TASK_PATH = /^\/tasks\/([^/]+)(?:\/move)?\/?$/;

const DOC_PATH = /^\/docs\/([^/]+)\/?$/;

function candidateOf(pathname: string): { kind: string; id: string } | null {
  const list = LIST_PATH.exec(pathname)?.[1];
  if (list !== undefined) return { kind: 'list', id: list };
  const task = TASK_PATH.exec(pathname)?.[1];
  if (task !== undefined) return { kind: 'task', id: task };
  const doc = DOC_PATH.exec(pathname)?.[1];
  return doc === undefined ? null : { kind: 'doc', id: doc };
}

export function chatHereOf(pathname: string, task: string | undefined): ChatHere | null {
  const panel = ChatHere.safeParse({ kind: 'task', id: task });
  if (panel.success) return panel.data;
  const route = ChatHere.safeParse(candidateOf(pathname));
  return route.success ? route.data : null;
}

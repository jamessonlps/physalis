import type { ApiClient } from '../core/client';
import { activeTaskIdOf } from '../endpoints/dependencies';
import { activeDocIdOf, linkTaskDoc, unlinkTaskDoc } from '../endpoints/item-references';
import { docLinkFailureOf, type DocLinkResult } from '../presenters/item-references';

export const MENTION_DEBOUNCE_MS = 250;

export async function linkDocToTask(client: ApiClient, workspaceId: string, taskId: string, docRef: string): Promise<DocLinkResult> {
  try {
    const docId = await activeDocIdOf(client, workspaceId, docRef);
    if (docId === null) return 'missing';
    await linkTaskDoc(client, workspaceId, taskId, docId);
    return 'ok';
  } catch (error) {
    return docLinkFailureOf(error);
  }
}

export async function unlinkDocFromTask(client: ApiClient, workspaceId: string, taskId: string, linkId: string): Promise<DocLinkResult> {
  try {
    await unlinkTaskDoc(client, workspaceId, taskId, linkId);
    return 'ok';
  } catch (error) {
    return docLinkFailureOf(error);
  }
}

export async function linkTaskToDoc(client: ApiClient, workspaceId: string, docRef: string, taskRef: string): Promise<DocLinkResult> {
  try {
    const [taskId, docId] = await Promise.all([activeTaskIdOf(client, workspaceId, taskRef), activeDocIdOf(client, workspaceId, docRef)]);
    if (taskId === null || docId === null) return 'missing';
    await linkTaskDoc(client, workspaceId, taskId, docId);
    return 'ok';
  } catch (error) {
    return docLinkFailureOf(error);
  }
}

export async function unlinkTaskFromDoc(client: ApiClient, workspaceId: string, taskRef: string, linkId: string): Promise<DocLinkResult> {
  try {
    const taskId = await activeTaskIdOf(client, workspaceId, taskRef);
    if (taskId === null) return 'missing';
    await unlinkTaskDoc(client, workspaceId, taskId, linkId);
    return 'ok';
  } catch (error) {
    return docLinkFailureOf(error);
  }
}

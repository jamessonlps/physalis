import {
  type ActivityChange,
  AgentSessionId,
  DocId,
  ListSessionWritesInput,
  SESSION_WRITE_OPERATIONS,
  SessionWriteOperation,
  TaskId,
  type SessionWriteTargetKind,
} from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { ActivityCursorKey } from '../../tasks/domain/cursor.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';

export const LIST_SESSION_WRITES_OPERATION = 'list_session_writes';

export { SESSION_WRITE_OPERATIONS, SessionWriteOperation };

export interface NormalizedSessionWrites {
  readonly sessionId: AgentSessionId;
  readonly limit: number;
  readonly after: ActivityCursorKey | null;
  readonly queryHash: string;
}

export function normalizeSessionWritesInput(sessionId: unknown, value: unknown): NormalizedSessionWrites {
  const id = parseOrFail(AgentSessionId, sessionId, ['sessionId']);
  const parsed = parseOrFail(ListSessionWritesInput, value);
  const queryHash = requestHash(LIST_SESSION_WRITES_OPERATION, { sessionId: id });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, ActivityCursorKey);
  return { sessionId: id, limit: parsed.limit, after, queryHash };
}

const StructureAfter = z.object({ id: z.uuid() });

export interface WriteTargetRef {
  readonly kind: SessionWriteTargetKind;
  readonly id: string;
}

export function writeTargetRef(operation: SessionWriteOperation, itemId: string | null, after: unknown, itemType: string | null = null): WriteTargetRef {
  switch (operation) {
    case 'create_space':
    case 'rename_space':
    case 'reorder_space':
      return { kind: 'space', id: StructureAfter.parse(after).id };
    case 'create_folder':
    case 'rename_folder':
    case 'move_folder':
      return { kind: 'folder', id: StructureAfter.parse(after).id };
    case 'create_list':
    case 'rename_list':
    case 'move_list':
      return { kind: 'list', id: StructureAfter.parse(after).id };
    case 'create_task':
    case 'update_task':
    case 'add_comment':
    case 'add_tag':
    case 'remove_tag':
    case 'set_field_value':
    case 'create_checklist':
    case 'add_checklist_item':
    case 'update_checklist_item':
    case 'set_task_parent':
    case 'set_recurrence':
    case 'add_reminder':
    case 'remove_reminder':
      return { kind: 'task', id: TaskId.parse(itemId) };
    case 'add_link':
    case 'remove_link':
    case 'add_attachment':
    case 'remove_attachment':
      return itemType === 'doc' ? { kind: 'doc', id: DocId.parse(itemId) } : { kind: 'task', id: TaskId.parse(itemId) };
    case 'create_doc':
    case 'append_to_doc':
    case 'edit_doc':
    case 'rename_doc':
    case 'archive_doc':
    case 'delete_doc':
    case 'restore_doc':
    case 'restore_doc_from_trash':
    case 'move_doc':
      return { kind: 'doc', id: DocId.parse(itemId) };
    case 'create_tag':
      return { kind: 'tag', id: StructureAfter.parse(after).id };
  }
}

const StructureName = z.object({ name: z.string() });
const DocTitle = z.object({ title: z.string() });

export function renameChanges(operation: SessionWriteOperation, before: unknown, after: unknown): ActivityChange[] {
  if (operation === 'rename_doc') return [{ field: 'title', from: DocTitle.parse(before).title, to: DocTitle.parse(after).title }];
  if (operation === 'rename_space' || operation === 'rename_folder' || operation === 'rename_list') {
    return [{ field: 'title', from: StructureName.parse(before).name, to: StructureName.parse(after).name }];
  }
  return [];
}

export const SESSION_MOVE_OPERATIONS = ['move_folder', 'move_list', 'move_doc', 'reorder_space'] as const satisfies readonly SessionWriteOperation[];

export function isSessionMove(operation: SessionWriteOperation): operation is (typeof SESSION_MOVE_OPERATIONS)[number] {
  return SESSION_MOVE_OPERATIONS.some((move) => move === operation);
}

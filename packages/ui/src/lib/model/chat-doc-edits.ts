export type ChatDocCardState = 'active' | 'archived' | 'trash' | 'gone';

export type DocOperationErrorItem = 'too_big' | 'doc_not_found' | 'invalid_content' | 'text_not_found' | 'ambiguous_match' | 'apply_failed' | 'changed_after';

export type ChatDocEditStatusItem = { status: 'pending' } | { status: 'applied' } | { status: 'failed'; code: DocOperationErrorItem };

export type ChatDocEditUndoItem = ({ status: 'pending' } | { status: 'applied' } | { status: 'failed'; code: DocOperationErrorItem }) & {
  restored: number;
  kept: number;
};

export interface ChatDocEditItem {
  editId: string;
  docId: string;
  ref: string;
  title: string;
  docState: ChatDocCardState;
  edit: ChatDocEditStatusItem;
  undo: ChatDocEditUndoItem | null;
}

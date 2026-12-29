import type { StatusEditorOptions } from '@physalis/ui';

import { useStatusEditor } from '../data/hooks';

export function useStatusEditorProps(listId: string): { statusEditor?: StatusEditorOptions } {
  const statusEditor = useStatusEditor(listId);
  return statusEditor !== null ? { statusEditor } : {};
}

import type { TaskChecklist, ChecklistEdit } from '#lib/domain';

export function applyChecklistEdit(checklist: TaskChecklist, edit: ChecklistEdit, newId: () => string): TaskChecklist | null {
  switch (edit.kind) {
    case 'delete':
      return null;
    case 'rename':
      return { ...checklist, title: edit.title };
    case 'add-item':
      return { ...checklist, items: [...checklist.items, { id: newId(), text: edit.text, done: false }] };
    case 'toggle-item':
      return {
        ...checklist,
        items: checklist.items.map((item) => (item.id === edit.itemId ? { ...item, done: edit.done } : item)),
      };
    case 'rename-item':
      return {
        ...checklist,
        items: checklist.items.map((item) => (item.id === edit.itemId ? { ...item, text: edit.text } : item)),
      };
    case 'delete-item':
      return { ...checklist, items: checklist.items.filter((item) => item.id !== edit.itemId) };
    case 'reorder-items': {
      const byId = new Map(checklist.items.map((item) => [item.id, item]));
      const ordered = edit.itemIds.flatMap((id) => byId.get(id) ?? []);
      return { ...checklist, items: ordered };
    }
  }
}

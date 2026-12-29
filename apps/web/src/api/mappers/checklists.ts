import type { Checklist as ApiChecklist } from '@physalis/contracts';
import type { TaskChecklist } from '@physalis/ui';

export function toChecklist(checklist: ApiChecklist): TaskChecklist {
  return {
    id: checklist.id,
    title: checklist.title,
    items: checklist.items.map((item) => ({ id: item.id, text: item.text, done: item.done })),
  };
}

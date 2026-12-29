import { m } from '@physalis/i18n';
import { ListChecksIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { Checklist } from '#domain/checklist';
import { checklistProgress, type ChecklistChange, type TaskDetail } from '#lib/domain';

import { SectionHeading } from './shared';

export function ChecklistsSection({
  checklists,
  onChange,
}: {
  checklists: TaskDetail['checklists'];
  onChange?: ((change: ChecklistChange) => void) | undefined;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const progress = checklistProgress(checklists);

  function commit() {
    const title = draft.trim();
    if (title !== '') onChange?.({ kind: 'add', title });
    setDraft('');
    setAdding(false);
  }

  if (checklists.length === 0 && !onChange) return null;

  return (
    <section aria-labelledby="panel-checklists">
      <SectionHeading
        aside={
          progress.total > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {m.tasks.checkedOfTotalItems(progress)}
            </span>
          ) : null
        }
      >
        <span id="panel-checklists">{m.tasks.checklists}</span>
      </SectionHeading>
      <div className="flex flex-col gap-3">
        {checklists.map((checklist) => (
          <Checklist
            key={checklist.id}
            checklist={checklist}
            {...(onChange
              ? {
                  onEdit: (edit) => {
                    onChange({ kind: 'edit', checklistId: checklist.id, edit });
                  },
                }
              : {})}
          />
        ))}
        {onChange ? (
          adding ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                commit();
              }}
            >
              <ListChecksIcon aria-hidden className="ml-1.5 size-4 shrink-0 text-muted-foreground" />
              <Input
                autoFocus
                aria-label={m.tasks.newChecklistName}
                placeholder={m.tasks.checklistName}
                className="h-8"
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                }}
                onBlur={() => {
                  if (draft.trim() === '') setAdding(false);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setDraft('');
                    setAdding(false);
                  }
                }}
              />
              <Button type="submit" size="sm" disabled={draft.trim() === ''}>
                {m.tasks.createChecklist}
              </Button>
            </form>
          ) : (
            <div>
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => {
                  setAdding(true);
                }}
              >
                <PlusIcon />
                {m.tasks.addChecklist}
              </Button>
            </div>
          )
        ) : null}
      </div>
    </section>
  );
}

import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { useState } from 'react';

import { Textarea } from '#components/textarea';
import { focusRing } from '#lib/styles';

export function EditableTitle({
  title,
  revision,
  onRename,
}: {
  title: string;
  revision: number;
  onRename?: ((title: string, baseRevision: number) => void) | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [baseRevision, setBaseRevision] = useState(revision);

  if (!onRename) {
    return <h2 className="text-2xl font-bold tracking-tight text-balance text-foreground">{title}</h2>;
  }

  function commit() {
    const next = draft.trim();
    if (next !== '' && next !== title) onRename?.(next, baseRevision);
    setEditing(false);
  }

  if (editing) {
    return (
      <Textarea
        autoFocus
        aria-label={m.tasks.taskTitle}
        rows={1}
        className="min-h-0 resize-none px-2 py-1 text-2xl font-bold tracking-tight"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setEditing(false);
          }
        }}
      />
    );
  }

  return (
    <h2 className="text-2xl font-bold tracking-tight text-balance text-foreground">
      <button
        type="button"
        title={m.tasks.clickToRename}
        onClick={() => {
          setDraft(title);
          setBaseRevision(revision);
          setEditing(true);
        }}
        className={cn(
          '-mx-2 w-full cursor-text rounded-md px-2 py-1 text-left transition-colors duration-fast hover:bg-accent/60',
          focusRing,
        )}
      >
        {title}
      </button>
    </h2>
  );
}

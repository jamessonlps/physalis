import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { PlusIcon } from 'lucide-react';
import { useState } from 'react';

import { Input } from '#components/input';

interface AddTaskRowProps {
  /** Status name of the group, for the field label. */
  statusName: string;
  onCreate: (title: string) => void;
}

function AddTaskRow({ statusName, onCreate }: AddTaskRowProps) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
        className={cn(
          'flex h-row w-full cursor-pointer items-center gap-2 border-b border-border pl-2.5 text-left text-sm text-muted-foreground',
          'transition-colors duration-fast hover:bg-accent/40 hover:text-foreground',
          'outline-none focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:ring-inset',
        )}
      >
        <PlusIcon aria-hidden className="size-4" />
        {m.lists.addTask}
      </button>
    );
  }

  return (
    <form
      className="flex h-row items-center gap-2 border-b border-border pr-2 pl-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        const value = title.trim();
        if (value === '') return;
        onCreate(value);
        setTitle('');
      }}
    >
      <PlusIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <Input
        autoFocus
        aria-label={m.lists.newTaskIn({ status: statusName })}
        placeholder={m.lists.addTaskPlaceholder}
        className="h-7"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
        }}
        onBlur={() => {
          if (title.trim() === '') setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setTitle('');
            setOpen(false);
          }
        }}
      />
    </form>
  );
}

export { AddTaskRow, type AddTaskRowProps };

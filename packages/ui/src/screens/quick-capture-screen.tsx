import { m } from '@physalis/i18n';
import { useEffect, useState } from 'react';

import { Button } from '#components/button';
import { Combobox } from '#components/combobox';
import { DatePicker } from '#components/date-picker';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/dialog';
import { Input } from '#components/input';
import { Kbd } from '#components/kbd';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { PriorityGlyph } from '#domain/priority-badge';
import { captureListId } from '#lib/capture-list';
import { PRIORITIES, PRIORITY_LABEL, type ListOption, type Priority, type QuickCaptureInput } from '#lib/domain';
import { isTypingTarget } from '#lib/keyboard';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';

export interface QuickCaptureScreenProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Lists where the task can land. */
  lists: ListOption[];
  /** List offered until the person picks one, usually the one on the screen; it may arrive after the dialog opens. */
  defaultListId?: string | null;
  today: string;
  /** What prevented creating; what was written stays in the dialog. */
  error?: string | null;
  pending?: boolean;
  onSubmit: (input: QuickCaptureInput) => void;
  /** The C key opens the dialog from any screen, outside text fields. */
  listenForShortcut?: boolean;
}

function isPriority(value: string): value is Priority {
  return PRIORITIES.some((priority) => priority === value);
}

function CaptureForm({
  lists,
  defaultListId,
  today,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  lists: ListOption[];
  defaultListId: string | null;
  today: string;
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (input: QuickCaptureInput) => void;
}) {
  const [title, setTitle] = useState('');
  const [chosenListId, setChosenListId] = useState<string | null>(null);
  const [priority, setPriority] = useState<Priority>('normal');
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const listId = captureListId(chosenListId, defaultListId, lists);
  const missingTitle = title.trim() === '';
  const missingList = listId === null;
  const noLists = lists.length === 0;

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (missingTitle || listId === null) return;
        onSubmit({ title: title.trim(), listId, priority, dueDate });
      }}
    >
      {noLists ? (
        <Callout tone="warning" title={m.tasks.createListFirstTitle}>
          {m.tasks.createListFirst}
        </Callout>
      ) : null}
      {error ? (
        <Callout tone="error" title={m.tasks.taskNotCreated}>
          {error}
        </Callout>
      ) : null}
      <FormField label={m.tasks.title} error={touched && missingTitle ? m.tasks.writeTitle : null}>
        <Input
          autoFocus
          placeholder={m.tasks.titlePlaceholder}
          value={title}
          maxLength={200}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={m.tasks.list} error={touched && missingList ? m.tasks.chooseList : null} className="sm:col-span-2">
          <Combobox
            label={m.tasks.list}
            placeholder={m.tasks.chooseListPlaceholder}
            searchPlaceholder={m.tasks.searchList}
            options={lists.map((list) => ({ value: list.id, label: list.name, description: list.location }))}
            value={listId}
            onChange={setChosenListId}
          />
        </FormField>
        <FormField label={m.tasks.priority}>
          <Select
            value={priority}
            onValueChange={(value) => {
              if (isPriority(value)) setPriority(value);
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((item) => (
                <SelectItem key={item} value={item}>
                  <PriorityGlyph priority={item} />
                  {PRIORITY_LABEL[item]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
        <FormField label={m.tasks.dueDate}>
          <DatePicker label={m.tasks.dueDate} value={dueDate} today={today} onChange={setDueDate} className="w-full" />
        </FormField>
      </div>
      <DialogFooter className="items-center">
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:mr-auto sm:flex">
          <Kbd>{m.tasks.keyEnter}</Kbd>
          {m.tasks.creates}
        </span>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" loading={pending} disabled={noLists}>
          {m.tasks.createTask}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function QuickCaptureScreen({
  open,
  onOpenChange,
  lists,
  defaultListId = null,
  today,
  error = null,
  pending = false,
  onSubmit,
  listenForShortcut = true,
}: QuickCaptureScreenProps) {
  useEffect(() => {
    if (!listenForShortcut) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'c' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target) || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      onOpenChange(true);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [listenForShortcut, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.tasks.quickCapture}</DialogTitle>
          <DialogDescription>{m.tasks.quickCaptureDescription}</DialogDescription>
        </DialogHeader>
        <CaptureForm
          lists={lists}
          defaultListId={defaultListId}
          today={today}
          error={error}
          pending={pending}
          onCancel={() => {
            onOpenChange(false);
          }}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}

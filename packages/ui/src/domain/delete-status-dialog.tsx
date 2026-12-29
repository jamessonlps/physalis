import { useState } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/dialog';
import { Label } from '#components/label';
import { RichMessage } from '#components/rich-message';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '#components/select';
import { STATUS_GROUP_LABEL } from '#lib/domain';
import {
  destinationGroups,
  needsDestination,
  statusTaskTotal,
  suggestDestination,
  type ListStatusItem,
} from '#lib/statuses';

import { StatusGlyph } from './status-badge';
import { StatusNotice } from './status-notice';

interface DeleteStatusDialogProps {
  /** The status to delete; null closes the dialog. */
  status: ListStatusItem | null;
  /** All the list's statuses, to choose the tasks' destination. */
  statuses: ListStatusItem[];
  /** Deletion in progress: the button shows a loading state. */
  busy?: boolean;
  /** What prevented the deletion; nothing was changed. */
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  /** `targetStatusId` is the tasks' destination, or null when no task uses the status. */
  onConfirm: (targetStatusId: string | null) => void;
}

function MoveTasksForm({
  status,
  statuses,
  busy,
  error,
  onConfirm,
}: {
  status: ListStatusItem;
  statuses: ListStatusItem[];
  busy: boolean;
  error: string | null;
  onConfirm: (targetStatusId: string | null) => void;
}) {
  const [target, setTarget] = useState<string | null>(() => suggestDestination(statuses, status.id));
  const destination = statuses.find((item) => item.id === target);
  const total = statusTaskTotal(status);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{m.organize.deleteStatusTitle({ name: status.name })}</DialogTitle>
        <DialogDescription>
          {m.organize.tasksUseStatus({ count: total, archived: status.archivedCount })}
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="status-destination">{m.organize.moveTasksTo}</Label>
        <Select value={target ?? ''} onValueChange={setTarget} disabled={busy}>
          <SelectTrigger id="status-destination" className="w-full">
            <SelectValue placeholder={m.organize.chooseStatus} />
          </SelectTrigger>
          <SelectContent>
            {destinationGroups(statuses, status.id).map(({ group, items }) => (
              <SelectGroup key={group}>
                <SelectLabel>{STATUS_GROUP_LABEL[group]}</SelectLabel>
                {items.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    <StatusGlyph group={item.group} color={item.color} />
                    {item.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
        {destination ? (
          <p className="text-sm text-pretty text-muted-foreground">
            <RichMessage
              text={m.organize.tasksGoTo({ count: total })}
              marks={{ destination: () => <span className="font-semibold text-foreground">{destination.name}</span> }}
            />
          </p>
        ) : null}
      </div>

      {error ? (
        <StatusNotice tone="error" title={m.organize.statusNotDeleted}>
          {error}
        </StatusNotice>
      ) : null}

      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost" disabled={busy}>
            {m.organize.keepStatus}
          </Button>
        </DialogClose>
        <Button
          variant="destructive"
          loading={busy}
          disabled={target === null}
          onClick={() => {
            if (target !== null) onConfirm(target);
          }}
        >
          {m.organize.deleteStatus}
        </Button>
      </DialogFooter>
    </>
  );
}

function DeleteStatusDialog({ status, statuses, busy = false, error = null, onOpenChange, onConfirm }: DeleteStatusDialogProps) {
  if (status && !needsDestination(status)) {
    return (
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title={m.organize.deleteStatusTitle({ name: status.name })}
        description={
          <>
            {m.organize.noTaskUsesStatus}
            {error ? <span className="mt-2 block text-destructive">{error}</span> : null}
          </>
        }
        confirmLabel={m.organize.deleteStatus}
        cancelLabel={m.organize.keepStatus}
        pending={busy}
        onConfirm={() => {
          onConfirm(null);
        }}
      />
    );
  }
  return (
    <Dialog open={status !== null} onOpenChange={onOpenChange}>
      <DialogContent role="alertdialog">
        {status ? <MoveTasksForm key={status.id} status={status} statuses={statuses} busy={busy} error={error} onConfirm={onConfirm} /> : null}
      </DialogContent>
    </Dialog>
  );
}

export { DeleteStatusDialog, type DeleteStatusDialogProps };

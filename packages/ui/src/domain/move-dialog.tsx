import { ArrowRightIcon, TriangleAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '#components/select';
import {
  STATUS_GROUP_LABEL,
  STATUS_GROUPS,
  type HierarchyTarget,
  type MoveDestination,
  type MoveRequest,
  type MoveSubject,
  type SpaceNode,
} from '#lib/domain';
import { defaultStatusMap, movingStatuses, sameStatuses } from '#lib/organize';

import { HierarchyPicker } from './hierarchy-picker';
import { RefChip } from './ref-chip';
import { StatusBadge } from './status-badge';

interface MovePanelProps {
  subjects: MoveSubject[];
  spaces: SpaceNode[];
  destinations: MoveDestination[];
  currentListId: string;
  pending?: boolean;
  error?: string | null;
  defaultListId?: string;
  onMove: (request: MoveRequest) => void;
  onCancel: () => void;
}

function MovePanel({
  subjects,
  spaces,
  destinations,
  currentListId,
  pending = false,
  error = null,
  defaultListId,
  onMove,
  onCancel,
}: MovePanelProps) {
  const [target, setTarget] = useState<HierarchyTarget | null>(defaultListId ? { kind: 'list', id: defaultListId } : null);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const groupId = useId();
  const destination = target ? destinations.find((item) => item.listId === target.id) : undefined;
  const statusRows = movingStatuses(subjects);
  const subtaskTotal = subjects.reduce((sum, subject) => sum + subject.subtasks.length, 0);
  const taskTotal = subjects.length + subtaskTotal;
  const samePlace = target?.id === currentListId;

  const statusMap = destination ? { ...defaultStatusMap(subjects, destination), ...overrides } : {};
  const needsMapping = destination !== undefined && !samePlace && !sameStatuses(subjects, destination);
  const complete = destination !== undefined && statusRows.every(({ status }) => statusMap[status.id] !== undefined);
  const canMove = destination !== undefined && !samePlace && complete && !pending;

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (canMove) onMove({ toListId: destination.listId, statusMap });
      }}
    >
      <section aria-label={m.organize.whatWillMove} className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">
          {m.organize.moveSummary({ count: subjects.length, subtasks: subtaskTotal })}
        </h3>
        <ul className="flex max-h-36 flex-col overflow-y-auto rounded-md border border-border">
          {subjects.map((subject) => (
            <li key={subject.ref} className="flex flex-col border-b border-border px-2.5 py-1.5 last:border-b-0">
              <span className="flex min-w-0 items-center gap-2 text-sm">
                <RefChip code={subject.ref} />
                <span className="truncate font-semibold">{subject.title}</span>
              </span>
              {subject.subtasks.length > 0 ? (
                <span className="pl-1 text-xs text-muted-foreground">
                  {m.organize.withSubtasks({ count: subject.subtasks.length, refs: subject.subtasks.map((subtask) => subtask.ref).join(', ') })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <div className="flex flex-col gap-1.5">
        <span id={groupId} className="text-sm font-semibold">
          {m.organize.destinationList}
        </span>
        <HierarchyPicker
          spaces={spaces}
          value={target}
          selectable={['list']}
          label={m.organize.destinationList}
          placeholder={m.organize.chooseTheList}
          onChange={(next) => {
            setTarget(next);
            setOverrides({});
          }}
        />
        {samePlace ? (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <TriangleAlertIcon aria-hidden className="size-3.5" />
            {m.organize.alreadyInList({ count: subjects.length })}
          </p>
        ) : null}
      </div>

      {destination && !samePlace ? (
        needsMapping ? (
          <section aria-label={m.organize.statusMappingLabel} className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <h3 className="text-sm font-semibold">{m.organize.otherStatuses}</h3>
              <p className="text-xs text-muted-foreground">
                {m.organize.mappingHint}
              </p>
            </div>
            <ul className="flex flex-col gap-1.5">
              {statusRows.map(({ status, count }) => {
                const current = statusMap[status.id];
                return (
                  <li key={status.id} className="flex items-center gap-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <StatusBadge status={status} variant="inline" />
                      <span className="text-xs text-muted-foreground">
                        {m.organize.taskCountInGroup({ count, group: STATUS_GROUP_LABEL[status.group] })}
                      </span>
                    </span>
                    <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <Select
                      {...(current === undefined ? {} : { value: current })}
                      onValueChange={(value) => {
                        setOverrides((existing) => ({ ...existing, [status.id]: value }));
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={m.organize.targetStatusFor({ name: status.name })} className="min-w-0 flex-1">
                        <SelectValue placeholder={m.organize.pickStatus} />
                      </SelectTrigger>
                      <SelectContent>
                        {STATUS_GROUPS.map((group) => {
                          const inGroup = destination.statuses.filter((item) => item.group === group);
                          return inGroup.length === 0 ? null : (
                            <SelectGroup key={group}>
                              <SelectLabel>{STATUS_GROUP_LABEL[group]}</SelectLabel>
                              {inGroup.map((item) => (
                                <SelectItem key={item.id} value={item.id}>
                                  {item.name}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </li>
                );
              })}
            </ul>
            {!complete ? (
              <p role="alert" className="flex items-center gap-1.5 text-xs text-warning">
                <TriangleAlertIcon aria-hidden className="size-3.5" />
                {m.organize.incompleteMapping}
              </p>
            ) : null}
          </section>
        ) : (
          <p className="text-sm text-muted-foreground">
            {m.organize.sameStatuses}
          </p>
        )
      ) : null}

      <p className="text-xs text-muted-foreground">
        {m.organize.historyKept({ count: taskTotal })}
      </p>

      {error ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/8 px-3 py-2 text-sm">
          <span className="font-semibold">{m.organize.nothingMoved}</span> {error}
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" disabled={!canMove} loading={pending}>
          {m.organize.moveButton({ count: subjects.length })}
        </Button>
      </div>
    </form>
  );
}

interface MoveDialogProps extends Omit<MovePanelProps, 'onCancel'> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function MoveDialog({ open, onOpenChange, ...panel }: MoveDialogProps) {
  const first = panel.subjects[0];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{panel.subjects.length === 1 && first ? m.organize.moveRef({ ref: first.ref }) : m.organize.moveTasksTitle({ count: panel.subjects.length })}</DialogTitle>
          <DialogDescription>{m.organize.moveDialogDescription}</DialogDescription>
        </DialogHeader>
        <MovePanel
          {...panel}
          onCancel={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

export { MoveDialog, MovePanel, type MoveDialogProps, type MovePanelProps };

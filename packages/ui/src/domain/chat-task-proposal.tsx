import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CalendarIcon, ListPlusIcon, PaperclipIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { Checkbox } from '#components/checkbox';
import { Combobox } from '#components/combobox';
import { AppLink } from '#components/link';
import { PRIORITY_LABEL } from '#lib/domain';
import { formatDate } from '#lib/format';
import {
  proposalAcceptInput,
  proposalAcceptedText,
  proposalCreateLabel,
  proposalDiscardedText,
  proposalFilesLabel,
  proposalListChoice,
  proposalPendingHint,
  proposalPriorityBadge,
  proposalSupersededText,
  type ChatProposalAcceptInput,
  type ChatProposalFile,
  type ChatProposalListOption,
  type ChatTaskProposalItem,
} from '#lib/chat';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';

interface ChatTaskProposalProps {
  proposal: ChatTaskProposalItem;
  /** The lists where the person can create the tasks. */
  listOptions?: ChatProposalListOption[];
  /** Accepting or discarding now: the fields and buttons are busy. */
  deciding?: boolean;
  /** The error message of the last attempt. */
  error?: string;
  /** Without this function (and without `onDiscard`), the card is read-only: no buttons. */
  onAccept?: (input: ChatProposalAcceptInput) => void;
  onDiscard?: () => void;
  className?: string;
}

function DueDate({ iso }: { iso: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
      <CalendarIcon aria-hidden className="size-3" />
      {formatDate(iso)}
    </span>
  );
}

function ProposedFiles({ title, files }: { title: string; files: ChatProposalFile[] }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label={proposalFilesLabel(title)} className="flex flex-wrap gap-1.5 pt-0.5">
      {files.map((file) => (
        <li key={file.ref} className="flex min-w-0 max-w-full items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 text-xs">
          <PaperclipIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <span title={file.name} className="min-w-0 truncate">
            {file.name}
          </span>
          <span className="shrink-0 font-mono text-2xs text-muted-foreground">{file.ref}</span>
        </li>
      ))}
    </ul>
  );
}

function DecidedProposal({ proposal, listOptions }: { proposal: ChatTaskProposalItem; listOptions: ChatProposalListOption[] }) {
  const outcome = proposal.outcome;
  if (outcome === null) return null;

  if (outcome.state === 'discarded' || outcome.state === 'superseded') {
    const superseded = outcome.state === 'superseded';
    return (
      <>
        <p className="text-sm font-semibold text-muted-foreground">{superseded ? proposalSupersededText() : proposalDiscardedText()}</p>
        <ul aria-label={superseded ? m.chat.supersededTasks : m.chat.discardedTasks} className="flex flex-col gap-1 opacity-60">
          {proposal.tasks.map((task, index) => {
            const id = `${proposal.proposalId}-${String(index)}`;
            return (
              <li key={id} className="truncate text-sm text-muted-foreground line-through">
                {task.title}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  const listName = listOptions.find((option) => option.id === outcome.listId)?.name ?? null;
  return (
    <>
      <p className="text-sm font-semibold">{proposalAcceptedText(outcome.tasks.length, listName)}</p>
      <ul aria-label={m.chat.createdTasks} className="flex flex-col gap-1">
        {outcome.tasks.map((task) => (
          <li key={task.id} className="flex min-w-0 items-center gap-2">
            <AppLink to={{ kind: 'task', ref: task.ref }} aria-label={m.chat.openItem({ ref: task.ref, title: task.title })} className={cn('shrink-0 rounded-xs', focusRing)}>
              <RefChip code={task.ref} />
            </AppLink>
            <span className="min-w-0 truncate text-sm">{task.title}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function ChatTaskProposal({ proposal, listOptions = [], deciding = false, error, onAccept, onDiscard, className }: ChatTaskProposalProps) {
  const [checked, setChecked] = useState<boolean[]>(() => proposal.tasks.map(() => true));
  const [chosenListId, setChosenListId] = useState<string | null>(null);
  const listId = proposalListChoice(chosenListId, proposal.listId, listOptions);
  const [action, setAction] = useState<'accept' | 'discard' | null>(null);
  const comboOptions = useMemo(
    () => listOptions.map((option) => ({ value: option.id, label: option.name, description: option.path })),
    [listOptions],
  );

  const decided = proposal.outcome !== null;
  const readOnly = !decided && onAccept === undefined;
  const input = proposalAcceptInput(listId, checked);
  const count = checked.filter(Boolean).length;

  return (
    <section
      data-slot="chat-task-proposal"
      data-state={proposal.outcome?.state ?? 'pending'}
      aria-label={m.chat.proposedTasks}
      className={cn('flex flex-col gap-3 rounded-lg border border-border bg-card p-3', className)}
    >
      <header className="flex items-start gap-2">
        <ListPlusIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-actor-agent" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-bold">{m.chat.proposedTasks}</h3>
          {decided ? null : <p className="text-xs text-pretty text-muted-foreground">{proposalPendingHint(proposal.replaces === true)}</p>}
        </div>
      </header>

      {decided ? (
        <DecidedProposal proposal={proposal} listOptions={listOptions} />
      ) : (
        <>
          <ul aria-label={m.chat.proposalTasks} className="flex flex-col divide-y divide-border border-y border-border">
            {proposal.tasks.map((task, index) => {
              const id = `${proposal.proposalId}-${String(index)}`;
              const badge = proposalPriorityBadge(task.priority);
              return (
                <li key={id} className="flex items-start gap-2 py-2">
                  {readOnly ? null : (
                    <Checkbox
                      id={id}
                      aria-labelledby={`${id}-title`}
                      checked={checked[index] ?? false}
                      disabled={deciding}
                      className="mt-0.5"
                      onCheckedChange={(value) => {
                        setChecked((current) => current.map((item, position) => (position === index ? value === true : item)));
                      }}
                    />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <label id={`${id}-title`} htmlFor={readOnly ? undefined : id} className="min-w-0 flex-1 text-sm text-pretty">
                        {task.title}
                      </label>
                      {task.dueDate === null ? null : <DueDate iso={task.dueDate} />}
                      {badge === null ? null : <Badge variant={badge === 'urgent' ? 'destructive' : 'warning'}>{PRIORITY_LABEL[badge]}</Badge>}
                    </div>
                    {task.description === null || task.description === '' ? null : (
                      <p title={task.description} className="truncate text-xs text-muted-foreground">
                        {task.description}
                      </p>
                    )}
                    <ProposedFiles title={task.title} files={task.files ?? []} />
                  </div>
                </li>
              );
            })}
          </ul>

          {readOnly ? null : (
            <div className="flex flex-col gap-1.5">
              <span aria-hidden className="text-xs font-semibold text-muted-foreground">
                {m.chat.list}
              </span>
              <Combobox
                label={m.chat.list}
                options={comboOptions}
                value={listId}
                placeholder={m.chat.chooseList}
                searchPlaceholder={m.chat.searchList}
                emptyText={m.chat.noList}
                disabled={deciding}
                onChange={(next) => {
                  if (next !== null) setChosenListId(next);
                }}
              />
            </div>
          )}

          {error === undefined ? null : (
            <p role="alert" className="text-xs text-pretty text-destructive">
              {error}
            </p>
          )}

          {onAccept === undefined && onDiscard === undefined ? null : (
            <div className="flex flex-wrap items-center gap-2">
              {onAccept ? (
                <Button
                  size="sm"
                  disabled={input === null || deciding}
                  loading={deciding && action !== 'discard'}
                  onClick={() => {
                    if (input === null) return;
                    setAction('accept');
                    onAccept(input);
                  }}
                >
                  {proposalCreateLabel(count)}
                </Button>
              ) : null}
              {onDiscard ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={deciding}
                  loading={deciding && action === 'discard'}
                  onClick={() => {
                    setAction('discard');
                    onDiscard();
                  }}
                >
                  {m.chat.aiDiscard}
                </Button>
              ) : null}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export { ChatTaskProposal, type ChatTaskProposalProps };

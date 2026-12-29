import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { BookOpenIcon, ChevronRightIcon, CircleAlertIcon, LoaderCircleIcon, ListPlusIcon, PencilLineIcon, SearchIcon, type LucideIcon } from 'lucide-react';

import type { ChatToolCall, ChatToolKind } from '#lib/chat';

const KIND_ICON: Record<ChatToolKind, LucideIcon> = {
  search: SearchIcon,
  read: BookOpenIcon,
  write: PencilLineIcon,
  propose: ListPlusIcon,
};

const OPEN_UP_TO = 3;

function ToolCallLine({ call }: { call: ChatToolCall }) {
  const Icon = call.status === 'failed' ? CircleAlertIcon : KIND_ICON[call.kind];
  return (
    <li data-status={call.status} className="flex min-w-0 items-start gap-1.5">
      {call.status === 'running' ? (
        <LoaderCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
      ) : (
        <Icon aria-hidden className={cn('mt-0.5 size-3.5 shrink-0', call.status === 'failed' && 'text-destructive')} />
      )}
      <span className="min-w-0 text-pretty">
        {call.label}{call.status === 'running' ? '…' : ''}
        {call.status === 'failed' ? (
          <span className="font-semibold text-foreground">{` ${m.chat.toolFailed}`}</span>
        ) : call.resultCount === undefined ? null : (
          <span className="tabular-nums"> · {call.resultCount === 0 ? m.chat.noResults : m.chat.results({ count: call.resultCount })}</span>
        )}
      </span>
    </li>
  );
}

interface ToolCallTraceProps {
  calls: ChatToolCall[];
  className?: string;
}

function ToolCallTrace({ calls, className }: ToolCallTraceProps) {
  if (calls.length === 0) return null;
  const list = (
    <ul className="flex flex-col gap-1">
      {calls.map((call) => (
        <ToolCallLine key={call.id} call={call} />
      ))}
    </ul>
  );
  const running = calls.some((call) => call.status === 'running');

  return (
    <div
      data-slot="tool-call-trace"
      aria-label={m.chat.toolCalls}
      role="group"
      aria-live={running ? 'polite' : undefined}
      className={cn('border-l-2 border-border pl-3 text-xs leading-snug text-muted-foreground', className)}
    >
      {calls.length <= OPEN_UP_TO || running ? (
        list
      ) : (
        <details className="group">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-xs outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40">
            <ChevronRightIcon aria-hidden className="size-3.5 transition-transform duration-fast group-open:rotate-90" />
            {m.chat.consulted({ count: calls.length })}
          </summary>
          <div className="mt-1.5">{list}</div>
        </details>
      )}
    </div>
  );
}

export { ToolCallTrace, type ToolCallTraceProps };

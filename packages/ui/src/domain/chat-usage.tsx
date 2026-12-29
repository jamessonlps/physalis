import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { GaugeIcon } from 'lucide-react';
import { useId } from 'react';

import { Button } from '#components/button';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Skeleton } from '#components/skeleton';
import {
  formatUsageTokens,
  usageButtonText,
  usageRowCostText,
  usageStateText,
  usageTotalCostText,
  type ChatUsage,
} from '#lib/chat';
import { focusRing } from '#lib/styles';

interface ChatUsageTableProps {
  usage: ChatUsage;
  className?: string;
}

const head = 'px-1.5 pb-1.5 text-right text-xs font-semibold text-muted-foreground';
const cell = 'px-1.5 py-1.5 text-right align-baseline text-xs whitespace-nowrap tabular-nums';

function ChatUsageTable({ usage, className }: ChatUsageTableProps) {
  return (
    <table data-slot="chat-usage-table" className={cn('w-full border-collapse', className)}>
      <thead>
        <tr className="border-b border-border">
          <th scope="col" className={cn(head, 'text-left')}>
            {m.chat.usageModel}
          </th>
          <th scope="col" className={head}>
            {m.chat.usageCalls}
          </th>
          <th scope="col" className={head}>
            {m.chat.usageInput}
          </th>
          <th scope="col" className={head}>
            {m.chat.usageOutput}
          </th>
          <th scope="col" className={head}>
            {m.chat.usageCost}
          </th>
        </tr>
      </thead>
      <tbody>
        {usage.rows.map((row) => (
          <tr key={`${row.provider}/${row.model}`} className="border-b border-border">
            <th scope="row" className="min-w-0 px-1.5 py-1.5 text-left align-baseline font-normal">
              <span className="block text-xs font-semibold text-pretty">{row.modelName}</span>
              <span className="block text-2xs text-muted-foreground">{row.providerName}</span>
            </th>
            <td className={cell}>{formatUsageTokens(row.calls)}</td>
            <td className={cell}>{formatUsageTokens(row.inputTokens)}</td>
            <td className={cell}>{formatUsageTokens(row.outputTokens)}</td>
            <td className={cn(cell, row.providerKind === 'local' && 'text-muted-foreground')}>{usageRowCostText(row)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" className="px-1.5 pt-1.5 text-left text-xs font-bold">
            {m.chat.usageTotal}
          </th>
          <td className={cn(cell, 'pt-1.5 font-bold')}>{formatUsageTokens(usage.total.calls)}</td>
          <td className={cn(cell, 'pt-1.5 font-bold')}>{formatUsageTokens(usage.total.inputTokens)}</td>
          <td className={cn(cell, 'pt-1.5 font-bold')}>{formatUsageTokens(usage.total.outputTokens)}</td>
          <td className={cn(cell, 'pt-1.5 font-bold')}>{usageTotalCostText(usage)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

interface ChatUsagePopoverProps {
  /** The conversation's usage; `null` or absent until it arrives. */
  usage?: ChatUsage | null;
  loading?: boolean;
  error?: boolean;
  /** Called every time the popover opens (and on "Try again"): the web loads the usage only then. */
  onOpen?: () => void;
  /** Popover already open on mount (for stories). */
  defaultOpen?: boolean;
  className?: string;
}

function ChatUsagePopover({ usage, loading = false, error = false, onOpen, defaultOpen = false, className }: ChatUsagePopoverProps) {
  const titleId = useId();
  if ((usage === undefined || usage === null) && onOpen === undefined) return null;

  const total = usageButtonText(usage);
  const label = total === null ? m.chat.usageTitle : m.chat.usageTitleTotal({ total });

  let body;
  if (loading) {
    body = (
      <div aria-busy className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
        <span className="sr-only">{usageStateText('loading')}</span>
      </div>
    );
  } else if (error) {
    body = (
      <div role="alert" className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{usageStateText('error')}</span>
        {onOpen ? (
          <Button variant="outline" size="sm" onClick={onOpen}>
            {m.common.tryAgain}
          </Button>
        ) : null}
      </div>
    );
  } else if (usage === undefined || usage === null || usage.rows.length === 0) {
    body = <p className="text-xs text-muted-foreground">{usageStateText('empty')}</p>;
  } else {
    body = <ChatUsageTable usage={usage} />;
  }

  return (
    <Popover
      defaultOpen={defaultOpen}
      onOpenChange={(open) => {
        if (open) onOpen?.();
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={label}
          data-slot="chat-usage-trigger"
          className={cn('shrink-0 gap-1 px-2 text-xs text-muted-foreground tabular-nums', focusRing, className)}
        >
          <GaugeIcon aria-hidden />
          {total}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-labelledby={titleId} collisionPadding={12} className="w-chat max-w-(--radix-popover-content-available-width)">
        <p id={titleId} className="pb-2 text-sm font-semibold">
          {m.chat.usageTitle}
        </p>
        {body}
      </PopoverContent>
    </Popover>
  );
}

export { ChatUsagePopover, ChatUsageTable, type ChatUsagePopoverProps, type ChatUsageTableProps };

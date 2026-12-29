import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { BellIcon, CheckCheckIcon, CircleAlertIcon, LaptopMinimalIcon, XIcon, type LucideIcon } from 'lucide-react';

import { Button } from '#components/button';
import type { Reminder, ReminderState } from '#lib/domain';
import { REMINDER_STATE_LABEL, describeReminderTrigger, reminderStateDetail } from '#lib/reminder';

const STATE_ICON: Record<ReminderState, { icon: LucideIcon; mark: string }> = {
  scheduled: { icon: BellIcon, mark: 'text-primary' },
  sent: { icon: CheckCheckIcon, mark: 'text-success' },
  recovered: { icon: LaptopMinimalIcon, mark: 'text-warning' },
  failed: { icon: CircleAlertIcon, mark: 'text-destructive' },
};

interface ReminderListProps {
  reminders: Reminder[];
  /** Removes the reminder; without this function, the list is read-only. */
  onRemove?: (id: string) => void;
  /** Tries to send a failed reminder again. */
  onRetry?: (id: string) => void;
  /** The task is closed: the scheduled one without a time explains that it comes back into force when reopened. */
  taskClosed?: boolean;
  className?: string;
}

function ReminderList({ reminders, onRemove, onRetry, taskClosed = false, className }: ReminderListProps) {
  if (reminders.length === 0) return null;
  return (
    <ul data-slot="reminder-list" className={cn('flex flex-col border-t border-border', className)}>
      {reminders.map((reminder) => {
        const { icon: Icon, mark } = STATE_ICON[reminder.state];
        return (
          <li key={reminder.id} data-state={reminder.state} className="group/reminder flex items-start gap-3 border-b border-border py-2">
            <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', mark)} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-foreground">
                <span className="font-semibold">{describeReminderTrigger(reminder.trigger)}</span>
                <span className="text-xs font-semibold text-muted-foreground">{REMINDER_STATE_LABEL[reminder.state]}</span>
              </p>
              <p className="text-xs text-pretty text-muted-foreground">{reminderStateDetail(reminder, taskClosed)}</p>
              {reminder.state === 'failed' && onRetry ? (
                <div className="pt-1">
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      onRetry(reminder.id);
                    }}
                  >
                    {m.common.tryAgain}
                  </Button>
                </div>
              ) : null}
            </div>
            {onRemove ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={m.tasks.removeReminder({ trigger: describeReminderTrigger(reminder.trigger) })}
                className="text-muted-foreground opacity-0 group-hover/reminder:opacity-100 focus-visible:opacity-100"
                onClick={() => {
                  onRemove(reminder.id);
                }}
              >
                <XIcon />
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export { ReminderList, type ReminderListProps };

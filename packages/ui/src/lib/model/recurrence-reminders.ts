import { m } from '@physalis/i18n';
import type { Priority } from '#lib/model/base';

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const WEEKDAYS: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

export const WEEKDAY_LABEL: Record<Weekday, string> = {
  0: m.tasks.weekdaySunday,
  1: m.tasks.weekdayMonday,
  2: m.tasks.weekdayTuesday,
  3: m.tasks.weekdayWednesday,
  4: m.tasks.weekdayThursday,
  5: m.tasks.weekdayFriday,
  6: m.tasks.weekdaySaturday,
};

export const WEEKDAY_SHORT: Record<Weekday, string> = {
  0: m.tasks.weekdayShortSunday,
  1: m.tasks.weekdayShortMonday,
  2: m.tasks.weekdayShortTuesday,
  3: m.tasks.weekdayShortWednesday,
  4: m.tasks.weekdayShortThursday,
  5: m.tasks.weekdayShortFriday,
  6: m.tasks.weekdayShortSaturday,
};

export type RecurrenceRule =
  | { kind: 'daily' }
  | { kind: 'weekly'; weekdays: Weekday[] }
  | { kind: 'monthly' }
  | { kind: 'every-n-days'; interval: number };

export interface Recurrence {
  rule: RecurrenceRule;
  from: 'due' | 'closed';
}

export type ReminderTrigger =
  | { kind: 'before-due'; daysBefore: number; time: string }
  | { kind: 'at'; at: string };

export type ReminderState = 'scheduled' | 'sent' | 'recovered' | 'failed';

export interface Reminder {
  id: string;
  trigger: ReminderTrigger;
  fireAt: string | null;
  state: ReminderState;
  sentAt: string | null;
  error: string | null;
}

export interface NotificationItem {
  id: string;
  taskRef: string;
  taskTitle: string;
  fireAt: string;
  sentAt: string;
  recovered: boolean;
  read: boolean;
}

export type FavoriteItem =
  | { kind: 'list'; id: string; name: string; location: string }
  | { kind: 'task'; ref: string; title: string };

export interface QuickCaptureInput {
  title: string;
  listId: string;
  priority: Priority;
  dueDate: string | null;
}

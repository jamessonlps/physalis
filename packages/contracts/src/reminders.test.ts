import { describe, expect, it } from 'vitest';
import {
  CreateReminderInput,
  DOMAIN_RESOURCES,
  ListNotificationsInput,
  ListNotificationsOutput,
  MarkNotificationsReadResponse,
  Notification,
  NOTIFICATIONS_CLEANUP_QUEUE,
  NotificationsCleanupPayload,
  Reminder,
  REMINDER_STATES,
  REMINDERS_DISPATCH_QUEUE,
  RemindersDispatchPayload,
  ReminderState,
  UnreadCountOutput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000002100';
const TASK_ID = '019a0000-0000-7000-8000-000000002101';

describe('[contracts:reminders] trigger, reminder and notifications', () => {
  it('[contracts:reminders] the trigger accepts "before the due date" and "at a moment"', () => {
    expect(CreateReminderInput.parse({ kind: 'before_due', daysBefore: 1, time: '09:00' })).toEqual({ kind: 'before_due', daysBefore: 1, time: '09:00' });
    expect(CreateReminderInput.parse({ kind: 'before_due', daysBefore: 0, time: '00:00' }).kind).toBe('before_due');
    expect(CreateReminderInput.parse({ kind: 'before_due', daysBefore: 365, time: '23:59' }).kind).toBe('before_due');
    expect(CreateReminderInput.parse({ kind: 'at', at: '2026-11-20T12:30:00.000Z' })).toEqual({ kind: 'at', at: '2026-11-20T12:30:00.000Z' });
    expect(CreateReminderInput.parse({ kind: 'at', at: '2026-11-20T09:30:00-03:00' }).kind).toBe('at');
  });

  it('[contracts:reminders] refuses a time outside HH:MM in 24 h, days outside 0 to 365 or fractional ones', () => {
    for (const time of ['9:5', '9:05', '24:00', '23:60', '09:00:00', '']) {
      expect(CreateReminderInput.safeParse({ kind: 'before_due', daysBefore: 1, time }).success).toBe(false);
    }
    for (const daysBefore of [-1, 366, 1.5]) {
      expect(CreateReminderInput.safeParse({ kind: 'before_due', daysBefore, time: '09:00' }).success).toBe(false);
    }
  });

  it('[contracts:reminders] refuses a field of the other trigger, an unknown trigger and an instant without a time zone', () => {
    expect(CreateReminderInput.safeParse({ kind: 'before_due', daysBefore: 1, time: '09:00', at: '2026-11-20T12:30:00.000Z' }).success).toBe(false);
    expect(CreateReminderInput.safeParse({ kind: 'at', at: '2026-11-20T12:30:00.000Z', time: '09:00' }).success).toBe(false);
    expect(CreateReminderInput.safeParse({ kind: 'at', at: '2026-11-20T12:30:00.000Z', daysBefore: 1 }).success).toBe(false);
    expect(CreateReminderInput.safeParse({ kind: 'later', at: '2026-11-20T12:30:00.000Z' }).success).toBe(false);
    expect(CreateReminderInput.safeParse({ kind: 'at', at: '2026-11-20T12:30:00' }).success).toBe(false);
    expect(CreateReminderInput.safeParse({ kind: 'at', at: '2026-11-20' }).success).toBe(false);
  });

  it('[contracts:reminders] the four states and the reminder without an optional field', () => {
    expect(REMINDER_STATES).toEqual(['scheduled', 'sent', 'recovered', 'failed']);
    expect(ReminderState.safeParse('cancelled').success).toBe(false);
    const reminder = {
      id: ID,
      taskId: TASK_ID,
      trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' },
      fireAt: null,
      state: 'failed',
      sentAt: null,
      errorCode: 'dispatch_failed',
    };
    expect(Reminder.parse(reminder).errorCode).toBe('dispatch_failed');
    expect(Reminder.safeParse({ ...reminder, errorCode: 'connection reset' }).success).toBe(false);
    expect(Reminder.safeParse({ ...reminder, fireAt: undefined }).success).toBe(false);
  });

  it('[contracts:reminders] the notifications page goes from 1 to 100, with 50 by default', () => {
    expect(ListNotificationsInput.parse({})).toEqual({ limit: 50 });
    expect(ListNotificationsInput.parse({ limit: 100, cursor: 'abc' })).toEqual({ limit: 100, cursor: 'abc' });
    for (const limit of [0, 101, 2.5]) expect(ListNotificationsInput.safeParse({ limit }).success).toBe(false);
    expect(ListNotificationsInput.safeParse({ cursor: '' }).success).toBe(false);
  });

  it('[contracts:reminders] notification, count and mark', () => {
    const notification = {
      id: ID,
      taskId: TASK_ID,
      taskRef: 'TASK-7',
      taskTitle: 'Review it',
      fireAt: '2026-11-20T12:00:00.000Z',
      sentAt: '2026-11-20T12:30:00.000Z',
      recovered: true,
      readAt: null,
    };
    expect(Notification.parse(notification).recovered).toBe(true);
    expect(ListNotificationsOutput.parse({ items: [notification], nextCursor: null }).items).toHaveLength(1);
    expect(UnreadCountOutput.safeParse({ unread: -1 }).success).toBe(false);
    expect(MarkNotificationsReadResponse.parse({ marked: 0 })).toEqual({ marked: 0 });
  });

  it('[contracts:reminders] the firing and cleanup queues carry only the payload base, and the new resources come into not_found', () => {
    expect(REMINDERS_DISPATCH_QUEUE).toBe('reminders.dispatch');
    expect(NOTIFICATIONS_CLEANUP_QUEUE).toBe('notifications.cleanup');
    const payload = { version: 1, workspaceId: ID };
    expect(RemindersDispatchPayload.parse(payload)).toEqual(payload);
    expect(NotificationsCleanupPayload.parse(payload)).toEqual(payload);
    expect(DOMAIN_RESOURCES).toContain('reminder');
    expect(DOMAIN_RESOURCES).toContain('notification');
  });
});

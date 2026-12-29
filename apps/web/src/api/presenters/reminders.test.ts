import { it, expect, describe } from 'vitest';
import { Reminder } from '@physalis/contracts';

import { toReminder } from '../mappers/reminders';
import { REMINDER_FAILED_TEXT } from './reminders';

const TASK = '00000000-0000-4000-8000-000000000101';
const R1 = '00000000-0000-4000-8000-000000000c01';

const apiReminder = (overrides: Record<string, unknown> = {}) => ({
  id: R1,
  taskId: TASK,
  trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' },
  fireAt: '2026-11-19T12:00:00.000Z',
  state: 'scheduled',
  sentAt: null,
  errorCode: null,
  ...overrides,
});

describe('[web-api:reminders] reminders client', () => {

  it('[web-api:reminders] the four states: scheduled without a time, sent, recovered and failed, with the screen sentence (never the server text)', () => {
    expect(toReminder(Reminder.parse(apiReminder({ fireAt: null })))).toMatchObject({ state: 'scheduled', fireAt: null, sentAt: null, error: null });
    expect(toReminder(Reminder.parse(apiReminder({ state: 'sent', sentAt: '2026-11-19T12:00:05.000Z' })))).toMatchObject({ state: 'sent', sentAt: '2026-11-19T12:00:05.000Z', error: null });
    expect(toReminder(Reminder.parse(apiReminder({ state: 'recovered', sentAt: '2026-11-19T13:00:00.000Z' })))).toMatchObject({ state: 'recovered', error: null });
    expect(toReminder(Reminder.parse(apiReminder({ state: 'failed', errorCode: 'dispatch_failed' })))).toMatchObject({ state: 'failed', error: REMINDER_FAILED_TEXT });
    expect(REMINDER_FAILED_TEXT).toBe("The reminder didn't go out.");
  });
});

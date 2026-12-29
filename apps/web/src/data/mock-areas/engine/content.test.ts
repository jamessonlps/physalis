import { beforeEach, describe, expect, it } from 'vitest';

import { taskId } from '../seed/seed';
import { markTaskNotificationsRead } from './content';
import { getState, mutate, resetState } from './store';

beforeEach(() => {
  resetState();
});

function readById(): Record<string, boolean> {
  return Object.fromEntries(getState().notifications.map((item) => [item.id, item.read]));
}

describe('simulated notifications', () => {
  it('[web:task-notifications-mock] opening the task marks all of its notifications and leaves the others\' alone', () => {
    mutate((current) => ({
      ...current,
      notifications: [{ id: 'not-extra', taskId: taskId(123), fireAt: current.now, sentAt: current.now, recovered: false, read: false }, ...current.notifications],
    }));
    expect(readById()).toMatchObject({ 'not-extra': false, 'not-4': false, 'not-3': false, 'not-2': false });

    markTaskNotificationsRead('TASK-123');

    expect(readById()).toEqual({ 'not-extra': true, 'not-4': true, 'not-3': false, 'not-2': false, 'not-1': true });
  });

  it('[web:task-notifications-mock] the ref in any letter case and a ref that does not exist do not mark the other tasks\' notifications', () => {
    markTaskNotificationsRead('task-116');
    expect(readById()).toMatchObject({ 'not-3': true, 'not-4': false, 'not-2': false });

    markTaskNotificationsRead('TASK-9999');
    expect(readById()).toMatchObject({ 'not-4': false, 'not-2': false });
  });
});

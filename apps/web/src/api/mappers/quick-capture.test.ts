import { it, expect, describe } from 'vitest';

import { captureTaskOf } from './quick-capture';

const LIST = '00000000-0000-4000-8000-0000000000c1';

describe('[web-api:quick-capture] quick capture in the API mode', () => {
  it('[web-api:quick-capture] the request carries the trimmed title and the explicit priority, including normal, and omits the empty due date', () => {
    expect(captureTaskOf({ title: '  Pay the bill  ', listId: LIST, priority: 'normal', dueDate: null })).toEqual({
      listId: LIST,
      title: 'Pay the bill',
      priority: 'normal',
    });
    expect('dueDate' in captureTaskOf({ title: 'a', listId: LIST, priority: 'normal', dueDate: null })).toBe(false);
    expect('dueDate' in captureTaskOf({ title: 'a', listId: LIST, priority: 'none', dueDate: '' })).toBe(false);
    expect(captureTaskOf({ title: 'a', listId: LIST, priority: 'none', dueDate: null }).priority).toBe('none');
  });

  it('[web-api:quick-capture] the chosen due date goes in the request, with the priority the person chose', () => {
    expect(captureTaskOf({ title: 'Deliver', listId: LIST, priority: 'urgent', dueDate: '2026-11-20' })).toEqual({
      listId: LIST,
      title: 'Deliver',
      priority: 'urgent',
      dueDate: '2026-11-20',
    });
  });
});

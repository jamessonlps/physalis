import { it, expect, describe } from 'vitest';

import { bulkSkippedText, bulkKeptText, bulkOccurrencesText } from './bulk';

describe('[web-api:batch-undo] the batch undo in the API', () => {

  it('[web-api:batch-undo] the sentences for each reason, for those that stayed and for the kept occurrences', () => {
    expect(
      bulkSkippedText([
        { ref: 'TASK-1', reason: 'conflict' },
        { ref: 'TASK-2', reason: 'conflict' },
        { ref: 'TASK-3', reason: 'not-found' },
        { ref: 'TASK-4', reason: 'start-after-due' },
      ]),
    ).toBe(
      'TASK-1, TASK-2 changed while you were selecting and were left out. TASK-3 no longer exists or was archived and was left out. ' +
        'TASK-4 would start after the due date and was left out.',
    );
    expect(bulkSkippedText([])).toBe('');
    expect([bulkKeptText(0), bulkKeptText(1), bulkKeptText(3)]).toEqual(['', '1 task changed later and was left as is.', '3 tasks changed later and were left as is.']);
    expect([bulkOccurrencesText(0), bulkOccurrencesText(2)]).toEqual(['', 'The next occurrences created on closing stay as they are.']);
  });
});

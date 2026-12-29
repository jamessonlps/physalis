import { it, expect, describe } from 'vitest';

import { contentFailurePhrase } from './tasks';

describe('[web-api:save-task-fields] saving the edit with field values', () => {

  it('[web-api:save-task-fields] the notice says which part failed and whether the central fields were saved', () => {
    expect(contentFailurePhrase('fields', 'TASK-1', undefined)).toEqual({ title: "The fields for TASK-1 weren't saved", description: 'Nothing was saved. Try again.' });
    expect(contentFailurePhrase('fields', 'TASK-1', 6)).toEqual({ title: "The fields for TASK-1 weren't saved", description: 'The other fields were saved. Try again.' });
    expect(contentFailurePhrase('tags', 'TASK-1', 6)).toEqual({ title: "The tags for TASK-1 weren't saved", description: 'The other fields were saved. Try again.' });
    expect(contentFailurePhrase('tags', 'TASK-1', undefined).description).toBe('Nothing was saved. Try again.');
  });
});

import { it, expect, describe, vi } from 'vitest';

import { localOnlySpacesStateOf } from './ai';

const policy = (spaceId: string, localOnly: boolean) => ({ spaceId, name: spaceId, localOnly });

describe('[web-api:local-only-policy-state] the "Local only" spaces of the sidebar in three states', () => {
  it('[web-api:local-only-policy-state] loading without data, error without data (with the retry), ready with the ids of the "Local only" spaces', () => {
    const retry = vi.fn();
    expect(localOnlySpacesStateOf({ status: 'pending', data: undefined }, retry)).toEqual({ state: 'loading' });
    const failed = localOnlySpacesStateOf({ status: 'error', data: undefined }, retry);
    expect(failed).toEqual({ state: 'error', retry });
    if (failed.state === 'error') failed.retry();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(localOnlySpacesStateOf({ status: 'success', data: [policy('sp-a', true), policy('sp-b', false)] }, retry)).toEqual({ state: 'ready', ids: ['sp-a'] });
    expect(localOnlySpacesStateOf({ status: 'success', data: [] }, retry)).toEqual({ state: 'ready', ids: [] });
  });

  it('[web-api:local-only-policy-state] a re-read that fails with data keeps the data: the policies already known still decide', () => {
    expect(localOnlySpacesStateOf({ status: 'error', data: [policy('sp-a', true)] }, () => undefined)).toEqual({ state: 'ready', ids: ['sp-a'] });
  });
});

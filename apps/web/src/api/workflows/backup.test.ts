import { it, expect, describe } from 'vitest';

import { backupRefetchInterval } from './backup';

function overviewWith(status: 'never' | 'pending' | 'ok' | 'failed') {
  return { validation: { status, requestedAt: null, validatedAt: null, errorCode: null } };
}

describe('[web-api:backup] backup', () => {

  it('[web-api:backup] the read is every 60 s and changes to 3 s only while the validation is pending', () => {
    expect(backupRefetchInterval(undefined)).toBe(60_000);
    expect(backupRefetchInterval(overviewWith('never'))).toBe(60_000);
    expect(backupRefetchInterval(overviewWith('ok'))).toBe(60_000);
    expect(backupRefetchInterval(overviewWith('failed'))).toBe(60_000);
    expect(backupRefetchInterval(overviewWith('pending'))).toBe(3_000);
  });
});

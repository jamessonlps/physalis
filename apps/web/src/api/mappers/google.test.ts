import { it, expect, describe } from 'vitest';
import { GOOGLE_SIGN_IN_ERRORS } from '@physalis/contracts';

import { googleErrorOf } from './google';

describe('[web-api:google-error-phrase] the sentence for each return code', () => {

  it('[web-api:google-error-phrase] ?google= only accepts the codes in the list; any other value is ignored', () => {
    for (const code of GOOGLE_SIGN_IN_ERRORS) expect(googleErrorOf(code)).toBe(code);
    for (const value of [undefined, null, '', 'INVALID_STATE', 'other', '<script>', 1, ['cancelled'], { cancelled: true }]) expect(googleErrorOf(value)).toBeNull();
  });
});

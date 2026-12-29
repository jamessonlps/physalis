import { describe, expect, it } from 'vitest';
import { fillEnvValues, valueOf } from './env-file.ts';

describe('environment file of the secret generators', () => {
  it('[ops:secret-in-place] the active empty line gets the value on its own line, without duplicating, and the rest of the file does not change', () => {
    const before = '# before\nA=1\n# Password\nSECRET=\nB=2\n';

    const after = fillEnvValues(before, [{ name: 'SECRET', value: 'xyz' }], ['# comment']);

    expect(after).toBe('# before\nA=1\n# Password\nSECRET=xyz\nB=2\n');
    expect(after.match(/^SECRET=/gm)).toHaveLength(1);
  });

  it('[ops:secret-in-place] the variable without an active line is appended at the end with the comment, sticking nothing to the last line; the commented one stays as it is', () => {
    const after = fillEnvValues('A=1\n# SECRET=example\nB=2', [{ name: 'SECRET', value: 'xyz' }], ['# generated']);

    expect(after).toBe('A=1\n# SECRET=example\nB=2\n\n# generated\nSECRET=xyz\n');
    expect(fillEnvValues('', [{ name: 'SECRET', value: 'xyz' }], [])).toBe('\nSECRET=xyz\n');
  });

  it('[ops:secret-in-place] with several variables, each one is filled in place or appended, and only the last active line of a repeated one changes', () => {
    const after = fillEnvValues('X=\nY=\nX=\n', [{ name: 'X', value: '1' }, { name: 'Z', value: '3' }], ['# c']);

    expect(after).toBe('X=\nY=\nX=1\n\n# c\nZ=3\n');
  });

  it('valueOf reads the last definition, without quotes, and ignores the commented one', () => {
    expect(valueOf('# A=1\nA="2"\n', 'A')).toBe('2');
    expect(valueOf('# A=1\n', 'A')).toBe('');
  });
});

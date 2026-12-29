import { describe, expect, it } from 'vitest';

import { joinPath, parentPathText, pathText, PATH_SEPARATOR } from './paths';

const PATH = [{ name: 'Personal' }, { name: 'Home' }, { name: 'Shopping' }];

describe('path presenter', () => {
  it('[web-api:presenter-path] the path joins the names with the separator, from the highest ancestor down to the last one', () => {
    expect(PATH_SEPARATOR).toBe(' › ');
    expect(pathText(PATH)).toBe('Personal › Home › Shopping');
    expect(joinPath(['Personal', 'Home'])).toBe('Personal › Home');
    expect(pathText([])).toBe('');
  });

  it('[web-api:presenter-path] a node’s place is the path without it: the list at the root of the space has no place', () => {
    expect(parentPathText(PATH)).toBe('Personal › Home');
    expect(parentPathText([{ name: 'Shopping' }])).toBe('');
    expect(parentPathText([])).toBe('');
  });
});

import { describe, expect, it } from 'vitest';
import { deterministicSample, MAX_OBJECTS_OPENED, MAX_TASKS_OPENED } from './sample.ts';

describe('sample of the open tasks', () => {
  it('[ops:restore-sample] up to the limit, opens all of them, in order', () => {
    const refs = ['TASK-1', 'TASK-2', 'TASK-3'];

    expect(deterministicSample(refs, 3)).toEqual(refs);
    expect(deterministicSample(refs, MAX_TASKS_OPENED)).toEqual(refs);
    expect(deterministicSample([], 5)).toEqual([]);
  });

  it('[ops:restore-sample] above the limit, a sample the size of the limit, spread out and always the same', () => {
    const many = Array.from({ length: 12_345 }, (_, index) => index);
    const sample = deterministicSample(many, MAX_TASKS_OPENED);

    expect(sample).toHaveLength(MAX_TASKS_OPENED);
    expect(sample[0]).toBe(0);
    expect(sample.at(-1)).toBeGreaterThan(12_300);
    expect(new Set(sample).size).toBe(MAX_TASKS_OPENED);
    expect(deterministicSample(many, MAX_TASKS_OPENED)).toEqual(sample);
    expect(deterministicSample(['a', 'b', 'c', 'd'], 2)).toEqual(['a', 'c']);
  });

  it('[ops:restore-sample] the size of the sample is an integer of at least 1', () => {
    expect(() => deterministicSample([1], 0)).toThrow(RangeError);
    expect(() => deterministicSample([1], 1.5)).toThrow(RangeError);
  });

  it('[ops:restore-sample] of the attachments, the round opens at most 10, spread over the list', () => {
    const keys = Array.from({ length: 25 }, (_, index) => `attachment-${String(index)}`);
    const sample = deterministicSample(keys, MAX_OBJECTS_OPENED);

    expect(MAX_OBJECTS_OPENED).toBe(10);
    expect(sample).toHaveLength(10);
    expect(sample[0]).toBe('attachment-0');
    expect(deterministicSample(keys.slice(0, 4), MAX_OBJECTS_OPENED)).toEqual(keys.slice(0, 4));
  });
});

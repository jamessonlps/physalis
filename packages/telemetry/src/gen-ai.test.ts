import { describe, expect, it } from 'vitest';
import { ALLOWED_ATTRIBUTES } from './attributes.ts';
import { GEN_AI_ATTRIBUTES, GEN_AI_CONTENT_ATTRIBUTES } from './gen-ai.ts';

describe('gen_ai.* names', () => {
  it('all names follow the gen_ai. prefix and are not repeated', () => {
    const names = [...Object.values(GEN_AI_ATTRIBUTES), ...Object.values(GEN_AI_CONTENT_ATTRIBUTES)];
    for (const name of names) expect(name).toMatch(/^gen_ai\.[a-z_.]+$/);
    expect(new Set(names).size).toBe(names.length);
  });

  it('the metadata is exportable and the content attributes never enter the allowed list', () => {
    for (const name of Object.values(GEN_AI_ATTRIBUTES)) expect(ALLOWED_ATTRIBUTES.has(name)).toBe(true);
    for (const name of Object.values(GEN_AI_CONTENT_ATTRIBUTES)) expect(ALLOWED_ATTRIBUTES.has(name)).toBe(false);
  });
});

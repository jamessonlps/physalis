import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AbsolutePathSchema, blankIsMissing, BrowserOriginSchema, DatabaseUrlSchema, describeEnvIssues, EnvErrorBase, envFailureMessage, isHttpsOrLoopbackUrl, originListSchema } from './env.ts';

describe('[contracts:env-database-url] DATABASE_URL shared by the processes', () => {
  it.each(['postgres://user:pw@127.0.0.1:5432/db', 'postgresql://user:pw@db.internal/db'])('[contracts:env-database-url] accepts %s', (url) => {
    expect(DatabaseUrlSchema.parse(url)).toBe(url);
  });

  it.each(['mysql://user:pw@db/db', 'http://db/db', 'not a url', ''])('[contracts:env-database-url] refuses %j', (value) => {
    expect(DatabaseUrlSchema.safeParse(value).success).toBe(false);
  });

  it('[contracts:env-database-url] a blank variable counts as absent when it goes through blankIsMissing', () => {
    const optional = z.string().optional().transform(blankIsMissing).pipe(DatabaseUrlSchema.optional());
    expect(blankIsMissing('')).toBeUndefined();
    expect(blankIsMissing(undefined)).toBeUndefined();
    expect(blankIsMissing(' ')).toBe(' ');
    expect(optional.parse('')).toBeUndefined();
    expect(optional.parse(undefined)).toBeUndefined();
    expect(optional.parse('postgres://u:p@h/d')).toBe('postgres://u:p@h/d');
    expect(optional.safeParse('mysql://u:p@h/d').success).toBe(false);
  });
});

describe('[contracts:env-origins] origin list with default and minimum by parameter', () => {
  it('[contracts:env-origins] without options the default is empty and the list may be empty', () => {
    const schema = originListSchema();
    expect(schema.parse(undefined)).toEqual([]);
    expect(schema.parse('')).toEqual([]);
    expect(schema.parse(' , ,')).toEqual([]);
  });

  it('[contracts:env-origins] min 1 applies the default when absent and refuses an empty list', () => {
    const schema = originListSchema({ default: 'http://localhost:5173', min: 1 });
    expect(schema.parse(undefined)).toEqual(['http://localhost:5173']);
    expect(schema.safeParse('').success).toBe(false);
    expect(schema.safeParse(' , ').success).toBe(false);
    const withoutDefault = originListSchema({ min: 1 });
    expect(withoutDefault.safeParse(undefined).success).toBe(false);
  });

  it('[contracts:env-origins] min 1 keeps the first origin typed as present', () => {
    const [first, ...rest] = originListSchema({ min: 1 }).parse('https://a.example, https://b.example');
    expect(first.toUpperCase()).toBe('HTTPS://A.EXAMPLE');
    expect(rest).toEqual(['https://b.example']);
  });

  it('[contracts:env-origins] trims, drops blank entries and normalizes with new URL(...).origin', () => {
    const schema = originListSchema();
    expect(schema.parse(' https://app.example/ , http://localhost:5173/path?x=1 ,,')).toEqual(['https://app.example', 'http://localhost:5173']);
    expect(BrowserOriginSchema.parse('https://app.example:8443/x')).toBe('https://app.example:8443');
  });

  it.each(['localhost:6274', 'ftp://client.example', 'https://ok.example,not-a-url', 'ws://app.example'])('[contracts:env-origins] refuses %j: only http(s) origins', (value) => {
    expect(originListSchema().safeParse(value).success).toBe(false);
    expect(originListSchema({ default: 'http://localhost:5173', min: 1 }).safeParse(value).success).toBe(false);
  });
});

describe('[contracts:env-outside-url] the address of an outside service', () => {
  it('[contracts:env-outside-url] accepts https anywhere and http only on 127.0.0.1 and localhost', () => {
    expect(isHttpsOrLoopbackUrl('https://api.github.com')).toBe(true);
    expect(isHttpsOrLoopbackUrl('http://127.0.0.1:4010')).toBe(true);
    expect(isHttpsOrLoopbackUrl('http://localhost:4010')).toBe(true);
    expect(isHttpsOrLoopbackUrl('http://api.github.com')).toBe(false);
    expect(isHttpsOrLoopbackUrl('ftp://127.0.0.1')).toBe(false);
    expect(isHttpsOrLoopbackUrl('not a url')).toBe(false);
  });
});

describe('AbsolutePathSchema', () => {
  it('accepts an absolute path and refuses a relative one with a custom issue', () => {
    expect(AbsolutePathSchema.parse('/run/physalis/worker.heartbeat')).toBe('/run/physalis/worker.heartbeat');
    const result = AbsolutePathSchema.safeParse('relative/path');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('custom');
    expect(AbsolutePathSchema.safeParse('').success).toBe(false);
  });

  it('keeps string methods after the check, so callers can bound the length', () => {
    expect(AbsolutePathSchema.max(5).safeParse('/abcdef').success).toBe(false);
    expect(AbsolutePathSchema.max(5).safeParse('/abcd').success).toBe(true);
  });
});

class SampleError extends EnvErrorBase {
  override readonly name = 'SampleError';
  constructor(problems: readonly string[]) {
    super('Invalid sample', problems);
  }
}

describe('env problems', () => {
  it('names each problem as NAME (code), with dotted paths, and never carries the value', () => {
    const result = z.object({ A: z.string(), B: z.object({ C: z.number() }) }).safeParse({ B: { C: 'database-secret' } });
    const issues = result.error?.issues ?? [];
    expect(describeEnvIssues(issues)).toEqual(['A (invalid_type)', 'B.C (invalid_type)']);
    expect(describeEnvIssues(issues).join()).not.toContain('database-secret');
  });

  it('drops repeated problems and keeps the order of the first one', () => {
    const result = z.object({ LIST: z.array(z.string().min(3)) }).safeParse({ LIST: ['a'] });
    const issues = result.error?.issues ?? [];
    expect(describeEnvIssues([...issues, ...issues])).toEqual(['LIST.0 (too_small)']);
  });

  it('formats the failure message with the heading, the problems and a final period', () => {
    expect(envFailureMessage('Invalid environment', ['A (invalid_type)', 'B (custom)'])).toBe('Invalid environment: A (invalid_type), B (custom).');
  });

  it('the base class builds the message and each subclass stays distinguishable by instanceof', () => {
    class OtherError extends EnvErrorBase {
      override readonly name = 'OtherError';
      constructor() {
        super('Other', ['X (custom)']);
      }
    }
    const error = new SampleError(['A (invalid_type)']);
    expect(error).toBeInstanceOf(EnvErrorBase);
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(SampleError);
    expect(error).not.toBeInstanceOf(OtherError);
    expect(error.name).toBe('SampleError');
    expect(error.message).toBe('Invalid sample: A (invalid_type).');
  });
});

import './zod-runtime.ts';
import { z } from 'zod';

export const blankIsMissing = (value: string | undefined): string | undefined => (value === '' ? undefined : value);

export const DatabaseUrlSchema = z.url({ protocol: /^postgres(ql)?$/ });

export const AbsolutePathSchema = z.string().refine((value) => value.startsWith('/'), { message: 'absolute path' });

export function isHttpsOrLoopbackUrl(value: string): boolean {
  const url = URL.parse(value);
  if (url === null) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost'));
}

export const BrowserOriginSchema = z.url({ protocol: /^https?$/ }).transform((origin) => new URL(origin).origin);

type OriginList<Shape extends z.ZodType> = z.ZodPipe<z.ZodPipe<z.ZodDefault<z.ZodString>, z.ZodTransform<string[], string>>, Shape>;

export interface OriginListOptions {
  readonly default?: string;
  readonly min?: 0 | 1;
}

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

export function originListSchema(options: { readonly default?: string; readonly min: 1 }): OriginList<z.ZodTuple<[typeof BrowserOriginSchema], typeof BrowserOriginSchema>>;
export function originListSchema(options?: { readonly default?: string; readonly min?: 0 }): OriginList<z.ZodArray<typeof BrowserOriginSchema>>;
export function originListSchema(options: OriginListOptions = {}): OriginList<z.ZodTuple<[typeof BrowserOriginSchema], typeof BrowserOriginSchema>> | OriginList<z.ZodArray<typeof BrowserOriginSchema>> {
  const list = z.string().default(options.default ?? '').transform(splitList);
  return options.min === 1 ? list.pipe(z.tuple([BrowserOriginSchema], BrowserOriginSchema)) : list.pipe(z.array(BrowserOriginSchema));
}

export function describeEnvIssues(issues: readonly z.core.$ZodIssue[]): string[] {
  return [...new Set(issues.map((issue) => `${issue.path.join('.')} (${issue.code})`))];
}

export function envFailureMessage(heading: string, problems: readonly string[]): string {
  return `${heading}: ${problems.join(', ')}.`;
}

export abstract class EnvErrorBase extends Error {
  protected constructor(heading: string, problems: readonly string[]) {
    super(envFailureMessage(heading, problems));
  }
}

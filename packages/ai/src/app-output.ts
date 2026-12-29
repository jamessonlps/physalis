import { FilterDraft, type FilterDraftGroup } from '@physalis/contracts';
import { z } from 'zod';
import { AiOutputError } from './errors.ts';

export const APP_OUTPUT_MAX_CHARS = 60_000;

export { AiOutputError };

const TITLES_PARSED_MAX = 50;

const DescriptionOutput = z.strictObject({ markdown: z.string() });
const SubtasksOutput = z.strictObject({ titles: z.array(z.string()).max(TITLES_PARSED_MAX) });
const FilterOutput = z.strictObject({ filter: FilterDraft.nullable() });

function jsonSlice(text: string): string | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start === -1 || end < start ? null : text.slice(start, end + 1);
}

function readJson(text: string): unknown {
  if (text.length > APP_OUTPUT_MAX_CHARS) throw new AiOutputError();
  const slice = jsonSlice(text);
  if (slice === null) throw new AiOutputError();
  try {
    const raw: unknown = JSON.parse(slice);
    return raw;
  } catch {
    throw new AiOutputError();
  }
}

function conferred<T>(schema: z.ZodType<T>, text: string): T {
  const parsed = schema.safeParse(readJson(text));
  if (!parsed.success) throw new AiOutputError();
  return parsed.data;
}

export const parseDescriptionOutput = (text: string): { readonly markdown: string } => conferred(DescriptionOutput, text);

export const parseSubtasksOutput = (text: string): { readonly titles: string[] } => conferred(SubtasksOutput, text);

export const parseFilterOutput = (text: string): { readonly filter: FilterDraftGroup | null } => conferred(FilterOutput, text);

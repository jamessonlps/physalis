import { isApiError } from '../core/errors';

export type FieldRefusal = 'name-taken' | 'native-name' | 'options-changed';

const REFUSAL_CODES: readonly { code: string; refusal: FieldRefusal }[] = [
  { code: 'name_taken', refusal: 'name-taken' },
  { code: 'native_field_name', refusal: 'native-name' },
  { code: 'unknown_option', refusal: 'options-changed' },
];

export function fieldRefusalOf(error: unknown): FieldRefusal | null {
  if (!isApiError(error) || error.kind !== 'validation') return null;
  return REFUSAL_CODES.find(({ code }) => error.issues.some((issue) => issue.code === code))?.refusal ?? null;
}

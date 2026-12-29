import { m } from '@physalis/i18n';

export type ContentPart = 'tags' | 'fields' | 'recurrence';

const FAILURE_TITLE: Record<ContentPart, (ref: string) => string> = {
  tags: (ref) => m.tasks.tagsNotSaved({ ref }),
  fields: (ref) => m.tasks.fieldsNotSaved({ ref }),
  recurrence: (ref) => m.tasks.recurrenceNotSaved({ ref }),
};

export function contentFailurePhrase(part: ContentPart, ref: string, savedRevision: number | undefined): { title: string; description: string } {
  return {
    title: FAILURE_TITLE[part](ref),
    description: savedRevision === undefined ? m.tasks.nothingSavedTryAgain : m.tasks.otherFieldsSavedTryAgain,
  };
}

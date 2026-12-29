import { m } from '@physalis/i18n';
import { savedTitleFrom, chatTitleFrom } from '@physalis/ui';

export const SAVED_ANSWER_TITLE = m.chat.savedAnswerTitle;

function proseTitle(markdown: string): string | null {
  const title = savedTitleFrom(markdown);
  return title === chatTitleFrom('') ? null : title;
}

export function saveTitleFor(answerMarkdown: string, questionMarkdown: string): string {
  return proseTitle(answerMarkdown) ?? proseTitle(questionMarkdown) ?? SAVED_ANSWER_TITLE;
}

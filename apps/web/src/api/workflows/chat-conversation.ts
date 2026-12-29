import type { ChatMessageData } from '@physalis/ui';

export function startDownload(href: string, fileName = ''): void {
  const link = document.createElement('a');
  link.href = href;
  link.download = fileName;
  link.rel = 'noopener';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

export function downloadText(fileName: string, text: string, mimeType = 'text/markdown;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  startDownload(url, fileName);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

export function answerEdited(messages: readonly (ChatMessageData | null)[]): boolean {
  return messages.some((message) => message?.toolCalls?.some((call) => call.kind === 'write') === true);
}

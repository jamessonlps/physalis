import { ChatStreamEvent } from '@physalis/contracts';

import { apiErrorFromResponse, invalidResponseError, networkError } from '../core/errors';

export interface ChatStreamOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  traceparent?: () => string | null;
}

export interface ChatStreamRequest {
  path: string;
  body: unknown;
  signal?: AbortSignal;
}

function frameData(frame: string): string | null {
  const data = frame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(line.startsWith('data: ') ? 'data: '.length : 'data:'.length));
  return data.length === 0 ? null : data.join('\n');
}

export async function* chatEventsOf(response: Response): AsyncGenerator<ChatStreamEvent> {
  const body = response.body;
  if (body === null) throw invalidResponseError(response);
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += chunk.value.replaceAll('\r\n', '\n');
      let end = buffer.indexOf('\n\n');
      while (end !== -1) {
        const data = frameData(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        end = buffer.indexOf('\n\n');
        if (data === null) continue;
        let payload: unknown;
        try {
          payload = JSON.parse(data);
        } catch (error) {
          throw invalidResponseError(response, error);
        }
        const parsed = ChatStreamEvent.safeParse(payload);
        if (!parsed.success) throw invalidResponseError(response);
        yield parsed.data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function openChatStream(request: ChatStreamRequest, options: ChatStreamOptions = {}): Promise<AsyncGenerator<ChatStreamEvent>> {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const now = options.now ?? (() => new Date());
  const headers = new Headers({ Accept: 'text/event-stream', 'Content-Type': 'application/json' });
  const traceparent = options.traceparent?.() ?? null;
  if (traceparent !== null) headers.set('traceparent', traceparent);
  let response: Response;
  try {
    response = await doFetch(`${options.baseUrl ?? '/api'}${request.path}`, {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      body: JSON.stringify(request.body),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  } catch (error) {
    if (request.signal?.aborted === true) throw error;
    throw networkError(error);
  }
  if (!response.ok) throw await apiErrorFromResponse(response, now());
  return chatEventsOf(response);
}

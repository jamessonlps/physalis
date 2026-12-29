import type { ChatStreamEvent } from '@physalis/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { chatEventsOf, openChatStream } from './chat-stream';
import { ApiError } from '../core/errors';

const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const QUESTION = '019a0000-0000-7000-8000-000000000c02';
const ANSWER = '019a0000-0000-7000-8000-000000000c03';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
const AT = '2026-11-19T12:00:00.000Z';

const START: ChatStreamEvent = {
  type: 'start',
  conversationId: CONVERSATION,
  userMessage: { id: QUESTION, role: 'user', status: null, markdown: 'What is the deadline?', createdAt: AT, context: [], feedback: null },
  assistantMessageId: ANSWER,
  provider: 'fake',
  model: 'fake-chat',
  traceId: TRACE,
};
const DELTA: ChatStreamEvent = { type: 'delta', text: 'The deadline is Friday.' };
const DONE: ChatStreamEvent = {
  type: 'done',
  message: { id: ANSWER, role: 'assistant', status: 'done', markdown: 'The deadline is Friday.', createdAt: AT, feedback: null, provider: 'fake', model: 'fake-chat' },
};

const frame = (event: ChatStreamEvent) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

function sseResponse(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

async function collect(events: AsyncIterable<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should reject');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[web-api:chat-adapter] the reader of the chat’s SSE stream', () => {
  it('[web-api:chat-adapter] joins the event split between reads, separates several in one read and ignores the ping', async () => {
    const whole = frame(START) + frame(DELTA) + frame(DONE);
    const cut = whole.indexOf('What');
    const response = sseResponse([': ping\n\n', whole.slice(0, cut), whole.slice(cut, cut + 5), whole.slice(cut + 5), ': ping\n\n']);

    expect(await collect(chatEventsOf(response))).toEqual([START, DELTA, DONE]);
  });

  it('[web-api:chat-adapter] accepts CRLF and `data:` without a space, and a frame with no end is left out', async () => {
    const response = sseResponse([`event: delta\r\ndata:${JSON.stringify(DELTA)}\r\n\r\n`, `data: ${JSON.stringify(DONE)}`]);

    expect(await collect(chatEventsOf(response))).toEqual([DELTA]);
  });

  it('[web-api:chat-adapter] an event outside the contract or broken JSON ends with invalid-response, after the valid ones', async () => {
    const invalid = chatEventsOf(sseResponse([frame(START), 'data: {"type":"delta","text":""}\n\n', frame(DONE)]));
    expect(await invalid.next()).toEqual({ done: false, value: START });
    const error = await rejectionOf(invalid.next());
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'invalid-response', status: 200 });

    const broken = await rejectionOf(collect(chatEventsOf(sseResponse(['data: {broken\n\n']))));
    expect(broken).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:chat-adapter] a response without a body is invalid-response; stopping the reading halfway releases the body', async () => {
    expect(await rejectionOf(collect(chatEventsOf(new Response(null, { status: 200 }))))).toMatchObject({ kind: 'invalid-response' });

    const response = sseResponse([frame(START), frame(DONE)]);
    for await (const event of chatEventsOf(response)) {
      expect(event).toEqual(START);
      break;
    }
    expect(response.body?.locked).toBe(true);
  });

  it('[web-api:chat-adapter] opens the stream with a POST in JSON through /api, with traceparent, without Idempotency-Key, and with the signal', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const controller = new AbortController();
    const events = await openChatStream(
      { path: '/workspaces/w/chat/conversations/c/messages', body: { text: 'oi' }, signal: controller.signal },
      {
        fetch: (input, init) => {
          seen.push({ url: urlOf(input), init });
          return Promise.resolve(sseResponse([frame(DELTA)]));
        },
        traceparent: () => `00-${TRACE}-00f067aa0ba902b7-01`,
      },
    );

    expect(await collect(events)).toEqual([DELTA]);
    const [call] = seen;
    expect(call?.url).toBe('/api/workspaces/w/chat/conversations/c/messages');
    expect(call?.init?.method).toBe('POST');
    expect(call?.init?.credentials).toBe('same-origin');
    expect(call?.init?.body).toBe('{"text":"oi"}');
    expect(call?.init?.signal).toBe(controller.signal);
    const headers = new Headers(call?.init?.headers);
    expect(headers.get('accept')).toBe('text/event-stream');
    expect(headers.get('traceparent')).toBe(`00-${TRACE}-00f067aa0ba902b7-01`);
    expect(headers.has('idempotency-key')).toBe(false);
  });

  it('[web-api:chat-adapter] the error before the stream comes out as an ApiError with the reason; without prefix, traceparent or signal it uses the global fetch', async () => {
    const reply = new Response(JSON.stringify({ error: { code: 'conflict', message: 'x', traceId: TRACE, details: { reason: 'ai_policy_local_only' } } }), { status: 409 });
    const global = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).has('traceparent')).toBe(false);
      expect(init?.signal).toBeUndefined();
      return Promise.resolve(reply);
    });
    vi.stubGlobal('fetch', global);

    const error = await rejectionOf(openChatStream({ path: '/p', body: {} }, { traceparent: () => null }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'conflict', status: 409, reason: 'ai_policy_local_only', traceId: TRACE });
    expect(global).toHaveBeenCalledWith('/api/p', expect.anything());

    vi.stubGlobal('fetch', () => Promise.resolve(sseResponse([frame(DONE)])));
    expect(await collect(await openChatStream({ path: '/p', body: {} }, { baseUrl: '/another' }))).toEqual([DONE]);
  });

  it('[web-api:chat-adapter] network down becomes unavailable; the request aborted by whoever asked propagates its own error', async () => {
    const offline = await rejectionOf(openChatStream({ path: '/p', body: {} }, { fetch: () => Promise.reject(new TypeError('outside')), now: () => new Date(AT) }));
    expect(offline).toMatchObject({ kind: 'unavailable', status: null });

    const controller = new AbortController();
    controller.abort();
    const aborted = new DOMException('stopped', 'AbortError');
    const stopped = await rejectionOf(openChatStream({ path: '/p', body: {}, signal: controller.signal }, { fetch: () => Promise.reject(aborted) }));
    expect(stopped).toBe(aborted);
  });
});

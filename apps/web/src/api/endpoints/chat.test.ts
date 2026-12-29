import { it, expect, describe } from 'vitest';
import type { ChatStreamEvent } from '@physalis/contracts';

import { sendQuestion, retryAnswer, sendFirstQuestion } from './chat';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const QUESTION = '019a0000-0000-7000-8000-000000000c02';
const ANSWER = '019a0000-0000-7000-8000-000000000c03';
const TASK = '019a0000-0000-7000-8000-000000000c04';

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

describe('[web-api:chat-adapter] the chat through the API', () => {

  it('[web-api:chat-adapter] sending and retrying go through the stream, with the client messageId and answerId and the context only with type and id', async () => {
    const event: ChatStreamEvent = { type: 'delta', text: 'Oi' };
    const seen: { url: string; body: unknown; signal: AbortSignal | null | undefined }[] = [];
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: urlOf(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, signal: init?.signal });
      return Promise.resolve(new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 }));
    };
    const controller = new AbortController();
    const selection = { providerId: 'fake', modelId: 'fake-chat' };

    const picked = { kind: 'task' as const, id: TASK, label: 'Client label' };
    const sent = await sendQuestion(WS, CONVERSATION, { messageId: QUESTION, text: 'Oi', context: [picked], selection, here: null }, { fetch, signal: controller.signal });
    for await (const received of sent) expect(received).toEqual(event);
    const retried = await retryAnswer(WS, CONVERSATION, ANSWER, selection, null, { fetch });
    for await (const received of retried) expect(received).toEqual(event);
    await sendQuestion(WS, CONVERSATION, { messageId: QUESTION, text: 'Oi', context: [], selection, here: null }, { fetch });
    await retryAnswer(WS, CONVERSATION, ANSWER, selection, null, { fetch, signal: controller.signal });

    const base = `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}`;
    expect(seen).toEqual([
      { url: `${base}/messages`, body: { messageId: QUESTION, text: 'Oi', context: [{ kind: 'task', id: TASK }], provider: 'fake', model: 'fake-chat' }, signal: controller.signal },
      { url: `${base}/retry`, body: { answerId: ANSWER, provider: 'fake', model: 'fake-chat' }, signal: undefined },
      { url: `${base}/messages`, body: { messageId: QUESTION, text: 'Oi', context: [], provider: 'fake', model: 'fake-chat' }, signal: undefined },
      { url: `${base}/retry`, body: { answerId: ANSWER, provider: 'fake', model: 'fake-chat' }, signal: controller.signal },
    ]);
  });
});

describe('[web-api:chat-adjustments-first-question] the first question goes through the route that creates the conversation', () => {
  it('[web-api:chat-adjustments-first-question] sendFirstQuestion sends the same body as the send to POST .../chat/messages', async () => {
    const event: ChatStreamEvent = { type: 'delta', text: 'Oi' };
    const seen: { url: string; body: unknown; signal: AbortSignal | null | undefined }[] = [];
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: urlOf(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, signal: init?.signal });
      return Promise.resolve(new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 }));
    };
    const controller = new AbortController();
    const selection = { providerId: 'fake', modelId: 'fake-chat' };
    const sent = await sendFirstQuestion(WS, { messageId: QUESTION, text: 'Oi', context: [{ kind: 'doc', id: TASK }], selection, here: null }, { fetch, signal: controller.signal });
    for await (const received of sent) expect(received).toEqual(event);
    await sendFirstQuestion(WS, { messageId: QUESTION, text: 'Oi', context: [], selection, here: null }, { fetch });
    expect(seen).toEqual([
      { url: `/api/workspaces/${WS}/chat/messages`, body: { messageId: QUESTION, text: 'Oi', context: [{ kind: 'doc', id: TASK }], provider: 'fake', model: 'fake-chat' }, signal: controller.signal },
      { url: `/api/workspaces/${WS}/chat/messages`, body: { messageId: QUESTION, text: 'Oi', context: [], provider: 'fake', model: 'fake-chat' }, signal: undefined },
    ]);
  });
});

describe('[web-api:chat-send-open-page] the open page goes in the send and in the retry', () => {
  const LIST = '019a0000-0000-7000-8000-000000000c11';

  it('[web-api:chat-send-open-page] the send, the first question and the retry carry the route `here`, and without a page the key does not go', async () => {
    const event: ChatStreamEvent = { type: 'delta', text: 'Oi' };
    const seen: { url: string; body: unknown }[] = [];
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: urlOf(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(new Response(`data: ${JSON.stringify(event)}\n\n`, { status: 200 }));
    };
    const selection = { providerId: 'fake', modelId: 'fake-chat' };
    const question = { messageId: QUESTION, text: 'Oi', context: [], selection };
    const drain = async (stream: Promise<AsyncGenerator<ChatStreamEvent>>) => {
      for await (const received of await stream) expect(received).toEqual(event);
    };
    const pages = [
      { kind: 'list', id: LIST },
      { kind: 'task', id: 'TASK-12' },
      { kind: 'doc', id: 'DOC-3' },
    ] as const;
    for (const here of pages) {
      await drain(sendQuestion(WS, CONVERSATION, { ...question, here }, { fetch }));
      await drain(retryAnswer(WS, CONVERSATION, ANSWER, selection, here, { fetch }));
    }
    await drain(sendFirstQuestion(WS, { ...question, here: pages[0] }, { fetch }));
    await drain(sendQuestion(WS, CONVERSATION, { ...question, here: null }, { fetch }));
    await drain(retryAnswer(WS, CONVERSATION, ANSWER, selection, null, { fetch }));
    await drain(sendFirstQuestion(WS, { ...question, here: null }, { fetch }));

    const base = `/api/workspaces/${WS}/chat`;
    const send = { messageId: QUESTION, text: 'Oi', context: [], provider: 'fake', model: 'fake-chat' };
    const again = { answerId: ANSWER, provider: 'fake', model: 'fake-chat' };
    expect(seen).toEqual([
      ...pages.flatMap((here) => [
        { url: `${base}/conversations/${CONVERSATION}/messages`, body: { ...send, here } },
        { url: `${base}/conversations/${CONVERSATION}/retry`, body: { ...again, here } },
      ]),
      { url: `${base}/messages`, body: { ...send, here: pages[0] } },
      { url: `${base}/conversations/${CONVERSATION}/messages`, body: send },
      { url: `${base}/conversations/${CONVERSATION}/retry`, body: again },
      { url: `${base}/messages`, body: send },
    ]);
  });
});

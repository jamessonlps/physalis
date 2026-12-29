import { randomUUID } from 'node:crypto';
import { ChatStreamEvent } from '@physalis/contracts';
import { expect, test } from '@playwright/test';

import { requireEnv } from './helpers.ts';
import { api, at, createArea, createTask, listAt, numberAt, parseSseFrames, signIn, textAt, token, workspaceOf } from './ai-and-search-kit.ts';

test('[e2e:chat-stream-through-proxy] the chat answer arrives as SSE through the Vite proxy, the re-read conversation brings it back and aborting the second question leaves it stopped', async ({ page }) => {
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'chat-api');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Review the plan ${token()}` });
  const base = `/workspaces/${ws.id}/chat/conversations`;
  const conversation = await api(page, 'POST', base, {});
  const conversationId = textAt(conversation, 'id');

  const messageId = randomUUID();
  const sent = await page.request.post(`/api${base}/${conversationId}/messages`, {
    data: { messageId, text: `Summarize ${task.ref}`, context: [], provider: 'fake', model: 'fake-chat' },
    headers: { Origin: requireEnv('E2E_BASE_URL') },
  });
  expect(sent.status()).toBe(200);
  expect(sent.headers()['content-type']).toBe('text/event-stream; charset=utf-8');
  expect(sent.headers()['cache-control']).toBe('no-store');
  expect(sent.headers()['x-accel-buffering']).toBe('no');
  const frames = parseSseFrames(await sent.text());
  const events = frames.map((frame) => ChatStreamEvent.parse(JSON.parse(frame.data)));
  expect(frames.map((frame) => frame.event)).toEqual(events.map((event) => event.type));
  const types = events.map((event) => event.type);
  expect(types[0]).toBe('start');
  expect(types.at(-1)).toBe('done');
  expect(types.indexOf('tool')).toBeGreaterThan(0);
  expect(types).toContain('delta');
  const tools = events.filter((event) => event.type === 'tool');
  expect(tools.map((event) => event.call.status)).toEqual(['running', 'done']);
  expect(tools.at(-1)?.call.label).toBe(`Read ${task.ref}`);
  expect(tools.at(-1)?.call.resultCount).toBe(1);
  const done = events.at(-1);
  if (done?.type !== 'done') throw new Error('the last frame is not done');
  expect(done.message.status).toBe('done');
  expect(done.message.citations?.map((citation) => `${String(citation.n)}:${citation.ref}`)).toEqual([`1:${task.ref}`]);
  expect(done.message.tasks?.map((card) => card.ref)).toEqual([task.ref]);
  expect(done.message.markdown).toContain('[1]');
  const streamed = events.filter((event) => event.type === 'delta').map((event) => event.text).join('');
  expect(streamed).toBe(done.message.markdown);

  const reread = await api(page, 'GET', `${base}/${conversationId}`);
  const messages = listAt(reread, 'messages');
  expect(messages.map((message) => textAt(message, 'role'))).toEqual(['user', 'assistant']);
  expect(textAt(messages[0], 'markdown')).toBe(`Summarize ${task.ref}`);
  expect(textAt(messages[1], 'id')).toBe(done.message.id);
  expect(textAt(messages[1], 'status')).toBe('done');
  expect(textAt(messages[1], 'markdown')).toBe(done.message.markdown);
  expect(at(messages[1], 'citations')).toEqual(done.message.citations);

  const second = await page.evaluate(
    async ({ url, body }) => {
      const controller = new AbortController();
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error('no body');
      const decoder = new TextDecoder();
      let text = '';
      while (!/event: delta\ndata: [^\n]*\n\n/.test(text)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      controller.abort();
      return { status: response.status, text };
    },
    {
      url: `/api${base}/${conversationId}/messages`,
      body: { messageId: randomUUID(), text: `Summarize ${task.ref} and wait until stopped`, context: [], provider: 'fake', model: 'fake-chat' },
    },
  );
  expect(second.status).toBe(200);
  const secondFrames = parseSseFrames(second.text);
  expect(secondFrames.map((frame) => frame.event)).not.toContain('done');
  expect(secondFrames.map((frame) => frame.event)).not.toContain('failed');
  const firstDelta = secondFrames.find((frame) => frame.event === 'delta');
  if (firstDelta === undefined) throw new Error('the first chunk did not arrive');
  const delta = ChatStreamEvent.parse(JSON.parse(firstDelta.data));
  if (delta.type !== 'delta') throw new Error('the frame is not delta');

  await expect
    .poll(
      async () => {
        const current = await api(page, 'GET', `${base}/${conversationId}`);
        const list = listAt(current, 'messages');
        return list.length === 4 ? textAt(list[3], 'status') : 'without the second response';
      },
      { timeout: 10_000 },
    )
    .toBe('stopped');
  const final = listAt(await api(page, 'GET', `${base}/${conversationId}`), 'messages');
  expect(textAt(final[3], 'markdown')).toBe(delta.text);
  expect(listAt(final[3], 'toolCalls').map((call) => textAt(call, 'label'))).toEqual([`Read ${task.ref}`]);
  expect(numberAt(final[3], 'toolCalls', 0, 'resultCount')).toBe(1);
});

import { it, expect, vi, describe, afterEach } from 'vitest';
import type { ChatMessageData } from '@physalis/ui';

import { startDownload, downloadText, answerEdited } from './chat-conversation';

describe('[web-api:chat-usage-and-export] export the conversation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function stubDocument() {
    const events: string[] = [];
    const link = {
      href: '',
      download: '',
      rel: '',
      hidden: false,
      click: () => events.push('click'),
      remove: () => events.push('remove'),
    };
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        events.push(`create:${tag}`);
        return link;
      },
      body: { append: () => events.push('append') },
    });
    return { link, events };
  }

  it('[web-api:chat-usage-and-export] the download is a link with `download` (without a name: the server header’s name applies), clicked and removed from the page', () => {
    const { link, events } = stubDocument();
    startDownload('/api/x');
    expect(link).toMatchObject({ href: '/api/x', download: '', rel: 'noopener', hidden: true });
    expect(events).toEqual(['create:a', 'append', 'click', 'remove']);
  });

  it('[web-api:chat-usage-and-export] the text generated in the browser downloads with the given name, and the Blob address is released afterwards', () => {
    vi.useFakeTimers();
    const { link, events } = stubDocument();
    const created: Blob[] = [];
    const revoked: string[] = [];
    vi.stubGlobal('URL', {
      createObjectURL: (blob: Blob) => {
        created.push(blob);
        return 'blob:chat';
      },
      revokeObjectURL: (url: string) => revoked.push(url),
    });
    downloadText('chat-2026-11-21.md', '# Chat');
    expect(link).toMatchObject({ href: 'blob:chat', download: 'chat-2026-11-21.md' });
    expect(events).toEqual(['create:a', 'append', 'click', 'remove']);
    expect(created[0]?.type).toBe('text/markdown;charset=utf-8');
    expect(revoked).toEqual([]);
    vi.runAllTimers();
    expect(revoked).toEqual(['blob:chat']);
  });
});

const at = '2026-11-21T12:00:00.000Z';
const message = (patch: Partial<ChatMessageData>): ChatMessageData => ({ id: 'm', role: 'assistant', markdown: '', createdAt: at, ...patch });

describe('[web-api:chat-usage-and-export] what to reread when an answer ends', () => {

  it('[web-api:chat-usage-and-export] the answer is edited when any of its queries writes (the `write` pill); searching, reading and proposing do not change a task', () => {
    const call = (kind: 'search' | 'read' | 'write' | 'propose') => ({ id: kind, kind, label: kind, status: 'done' as const });
    expect(answerEdited([null, message({}), message({ toolCalls: [call('search'), call('read'), call('propose')] })])).toBe(false);
    expect(answerEdited([message({ toolCalls: [call('read'), call('write')] })])).toBe(true);
    expect(answerEdited([])).toBe(false);
  });
});

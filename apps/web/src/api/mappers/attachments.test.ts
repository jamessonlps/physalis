import { it, expect, describe, afterEach, vi } from 'vitest';
import { Attachment as ApiAttachment } from '@physalis/contracts';

import { toAttachment, fileContentPath } from './attachments';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TASK = '00000000-0000-4000-8000-000000000101';
const FILE = '00000000-0000-4000-8000-000000000701';
const ATTACHMENT = '00000000-0000-4000-8000-000000000702';
const ME = '00000000-0000-4000-8000-0000000000f1';
const AGENT = '00000000-0000-4000-8000-0000000000f2';

function apiAttachment(overrides: Record<string, unknown> = {}, fileOverrides: Record<string, unknown> = {}) {
  return {
    id: ATTACHMENT,
    ownerId: TASK,
    file: { id: FILE, ref: 'FILE-1', name: 'contract.pdf', mimeType: 'application/pdf', sizeBytes: 2048, ...fileOverrides },
    author: { id: ME, kind: 'user', name: 'John Doe' },
    createdAt: '2026-11-18T15:00:00.000Z',
    ...overrides,
  };
}

describe('[web-api:attachments] attachments client', () => {

  it('[web-api:attachments] toAttachment gives the interface type: ready, 100%, the author with "You", and the preview only for raster image and PDF', () => {
    const pdf = toAttachment(ApiAttachment.parse(apiAttachment()), WS, ME);

    expect(pdf).toEqual({
      id: ATTACHMENT,
      name: 'contract.pdf',
      mime: 'application/pdf',
      sizeBytes: 2048,
      status: 'ready',
      progress: 100,
      error: null,
      uploadedBy: { id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true },
      at: '2026-11-18T15:00:00.000Z',
      previewUrl: `/api/workspaces/${WS}/files/${FILE}/content`,
      downloadUrl: `/api/workspaces/${WS}/files/${FILE}/content`,
    });
    for (const mimeType of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']) {
      expect(toAttachment(ApiAttachment.parse(apiAttachment({}, { mimeType })), WS, ME).previewUrl, mimeType).toBe(`/api/workspaces/${WS}/files/${FILE}/content`);
    }
    for (const mimeType of ['image/svg+xml', 'text/html', 'text/plain', 'application/zip', 'application/octet-stream']) {
      expect(toAttachment(ApiAttachment.parse(apiAttachment({}, { mimeType })), WS, ME).previewUrl, mimeType).toBeNull();
    }
  });

  it('[web-api:owner-attachment-list] toAttachment gives the download address for any type, and the preview address only for the five the server serves inline', () => {
    const everything = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'image/svg+xml', 'text/html', 'text/plain', 'application/zip', 'application/octet-stream'];

    for (const mimeType of everything) {
      expect(toAttachment(ApiAttachment.parse(apiAttachment({}, { mimeType })), WS, ME, '/b').downloadUrl, mimeType).toBe(`/b/workspaces/${WS}/files/${FILE}/content`);
    }
  });

  it('[web-api:attachments] the agent author stays as agent and another person\'s without the mark; the address prefix is the one given', () => {
    const byAgent = toAttachment(ApiAttachment.parse(apiAttachment({ author: { id: AGENT, kind: 'agent', name: 'Codex' } })), WS, ME, '/another-base');
    const other = toAttachment(ApiAttachment.parse(apiAttachment()), WS, null);

    expect(byAgent.uploadedBy).toEqual({ id: AGENT, name: 'Codex', kind: 'agent' });
    expect(byAgent.previewUrl).toBe(`/another-base/workspaces/${WS}/files/${FILE}/content`);
    expect(other.uploadedBy).toEqual({ id: ME, name: 'John Doe', kind: 'human' });
    expect(fileContentPath(WS, FILE)).toBe(`/api/workspaces/${WS}/files/${FILE}/content`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

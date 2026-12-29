import { describe, expect, it } from 'vitest';
import { COLLAB_STORED_TYPE, CollabStoredMessage, parseCollabStoredMessage } from './index.ts';

const SNAPSHOT = Buffer.from([0, 1, 2, 250, 251]).toString('base64');
const message = (fields: Record<string, unknown> = {}) => JSON.stringify({ type: COLLAB_STORED_TYPE, snapshot: SNAPSHOT, storedAt: '2026-11-18T14:32:10.000Z', ...fields });

describe('[contracts:collaboration-saved] the collab write confirmation', () => {
  it('[contracts:collaboration-saved] the valid message is read in full', () => {
    expect(COLLAB_STORED_TYPE).toBe('stored');
    expect(parseCollabStoredMessage(message())).toEqual({ type: 'stored', snapshot: SNAPSHOT, storedAt: '2026-11-18T14:32:10.000Z' });
    expect(CollabStoredMessage.safeParse({ type: 'stored', snapshot: SNAPSHOT, storedAt: null }).success).toBe(true);
  });

  it('[contracts:collaboration-saved] a null storedAt is valid (the state the server takes on load)', () => {
    expect(parseCollabStoredMessage(message({ storedAt: null }))).toEqual({ type: 'stored', snapshot: SNAPSHOT, storedAt: null });
  });

  it('[contracts:collaboration-saved] broken JSON, empty or not an object gives null, without throwing', () => {
    for (const payload of ['{"type":', '', 'is not json', 'null', '42', '"stored"', '[]']) {
      expect(parseCollabStoredMessage(payload)).toBeNull();
    }
  });

  it('[contracts:collaboration-saved] another message type gives null', () => {
    expect(parseCollabStoredMessage(message({ type: 'saved' }))).toBeNull();
    expect(parseCollabStoredMessage(JSON.stringify({ snapshot: SNAPSHOT, storedAt: null }))).toBeNull();
  });

  it('[contracts:collaboration-saved] a snapshot that is not base64 gives null', () => {
    for (const snapshot of ['this is not base64!', '@@@@', 12, null]) {
      expect(parseCollabStoredMessage(message({ snapshot }))).toBeNull();
    }
    expect(parseCollabStoredMessage(JSON.stringify({ type: 'stored', storedAt: null }))).toBeNull();
  });

  it('[contracts:collaboration-saved] a storedAt that is not an ISO date gives null', () => {
    for (const storedAt of ['yesterday', '18/11/2026', 1763476330000, '2026-11-18']) {
      expect(parseCollabStoredMessage(message({ storedAt }))).toBeNull();
    }
    expect(parseCollabStoredMessage(JSON.stringify({ type: 'stored', snapshot: SNAPSHOT }))).toBeNull();
  });
});

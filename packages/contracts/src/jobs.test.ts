import { describe, expect, it } from 'vitest';
import {
  CHUNK_EMBED_QUEUE,
  CHUNKS_PER_ITEM_MAX,
  ChunkEmbedPayload,
  EXTRACT_QUEUE,
  ExtractPayload,
  ItemJobPayload,
  JOB_PAYLOAD_VERSION,
  JobPayloadBase,
  LINK_ITEM_QUEUE,
  LINK_QUEUE,
  LinkItemPayload,
  LINK_SWEEP_BATCH_SIZE,
  LINK_SWEEP_MAX_ITEMS,
  LINK_TARGETS_MAX,
  LinkPayload,
  REINDEX_QUEUE,
  ReindexPayload,
} from './index.ts';

const WORKSPACE = '019a0000-0000-7000-8000-000000001100';
const BASE = { version: JOB_PAYLOAD_VERSION, workspaceId: WORKSPACE };

describe('[contracts:versioned-job-payload] base of every queue payload', () => {
  it('[contracts:versioned-job-payload] accepts version 1 with the workspace, with or without the trace of whoever enqueued', () => {
    expect(JobPayloadBase.parse(BASE)).toEqual(BASE);
    const traced = { ...BASE, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
    expect(JobPayloadBase.parse(traced)).toEqual(traced);
  });

  it('[contracts:versioned-job-payload] refuses a version other than 1 and a missing workspaceId', () => {
    expect(JobPayloadBase.safeParse({ ...BASE, version: JOB_PAYLOAD_VERSION + 1 }).success).toBe(false);
    expect(JobPayloadBase.safeParse({ workspaceId: WORKSPACE }).success).toBe(false);
    expect(JobPayloadBase.safeParse({ version: JOB_PAYLOAD_VERSION }).success).toBe(false);
  });

  it('[contracts:versioned-job-payload] refuses malformed traceId and spanId', () => {
    for (const traceId of ['abc', 'A'.repeat(32), 'g'.repeat(32), 'a'.repeat(33)]) {
      expect(JobPayloadBase.safeParse({ ...BASE, traceId }).success).toBe(false);
    }
    for (const spanId of ['abc', 'B'.repeat(16), 'z'.repeat(16), 'b'.repeat(32)]) {
      expect(JobPayloadBase.safeParse({ ...BASE, spanId }).success).toBe(false);
    }
  });

  it('[contracts:versioned-job-payload] the item payload extends the base and keeps the same refusals', () => {
    const payload = { ...BASE, itemId: WORKSPACE, revision: 3, traceId: 'c'.repeat(32), spanId: 'd'.repeat(16) };

    expect(ItemJobPayload.parse(payload)).toEqual(payload);
    expect(ItemJobPayload.safeParse({ ...payload, version: 2 }).success).toBe(false);
    expect(ItemJobPayload.safeParse({ ...payload, workspaceId: undefined }).success).toBe(false);
    expect(ItemJobPayload.safeParse({ ...payload, spanId: 'x' }).success).toBe(false);
    expect(ItemJobPayload.safeParse({ ...payload, revision: 0 }).success).toBe(false);
  });
});

describe('[contracts:indexing-job] payloads of the indexing queues', () => {
  const ITEM = '019a0000-0000-7000-8000-000000002200';

  it('[contracts:indexing-job] chunk-embed carries the base and the itemId uuid, versioned and strict', () => {
    const payload = { ...BASE, itemId: ITEM };
    expect(CHUNK_EMBED_QUEUE).toBe('chunk-embed');
    expect(ChunkEmbedPayload.parse(payload)).toEqual(payload);
    const traced = { ...payload, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
    expect(ChunkEmbedPayload.parse(traced)).toEqual(traced);
    expect(ChunkEmbedPayload.safeParse({ ...payload, version: 2 }).success).toBe(false);
    expect(ChunkEmbedPayload.safeParse({ ...payload, itemId: 'TASK-1' }).success).toBe(false);
    expect(ChunkEmbedPayload.safeParse(BASE).success).toBe(false);
    expect(ChunkEmbedPayload.safeParse({ ...payload, revision: 3 }).success).toBe(false);
  });

  it('[contracts:indexing-job] reindex is only the base, versioned and strict', () => {
    expect(REINDEX_QUEUE).toBe('reindex');
    expect(ReindexPayload.parse(BASE)).toEqual(BASE);
    expect(ReindexPayload.safeParse({ ...BASE, version: 2 }).success).toBe(false);
    expect(ReindexPayload.safeParse({ version: JOB_PAYLOAD_VERSION }).success).toBe(false);
    expect(ReindexPayload.safeParse({ ...BASE, itemId: ITEM }).success).toBe(false);
    expect(CHUNKS_PER_ITEM_MAX).toBe(1000);
  });
});

describe('[contracts:links-and-context] payload of the link queue', () => {
  it('[contracts:links-and-context] link is one job per workspace: the strict, versioned base, without itemId', () => {
    expect(LINK_QUEUE).toBe('link');
    expect(LinkPayload.parse(BASE)).toEqual(BASE);
    const traced = { ...BASE, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
    expect(LinkPayload.parse(traced)).toEqual(traced);
    expect(LinkPayload.safeParse({ ...BASE, version: 2 }).success).toBe(false);
    expect(LinkPayload.safeParse({ ...BASE, itemId: WORKSPACE }).success).toBe(false);
    expect(LinkPayload.safeParse({ version: JOB_PAYLOAD_VERSION }).success).toBe(false);
  });

  it('[contracts:links-and-context] the caps of the sweep and of the targets', () => {
    expect([LINK_SWEEP_BATCH_SIZE, LINK_SWEEP_MAX_ITEMS, LINK_TARGETS_MAX]).toEqual([50, 500, 200]);
  });
});

describe('[contracts:extraction-job] payload of the text extraction queue', () => {
  it('[contracts:extraction-job] the queue is called extract and the payload is the base, versioned and strict', () => {
    expect(EXTRACT_QUEUE).toBe('extract');
    expect(ExtractPayload.parse(BASE)).toEqual(BASE);
    const traced = { ...BASE, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
    expect(ExtractPayload.parse(traced)).toEqual(traced);
    expect(ExtractPayload.safeParse({ ...BASE, version: JOB_PAYLOAD_VERSION + 1 }).success).toBe(false);
    expect(ExtractPayload.safeParse({ version: JOB_PAYLOAD_VERSION }).success).toBe(false);
    expect(ExtractPayload.safeParse({ ...BASE, fileId: '019a0000-0000-7000-8000-000000002200' }).success).toBe(false);
  });
});

describe('[contracts:link-item-job] payload of the queue of the links of one item', () => {
  const WS = '019a0000-0000-7000-8000-000000004001';
  const ITEM = '019a0000-0000-7000-8000-000000004002';

  it('[contracts:link-item-job] the queue is link-item and the payload carries the base and the itemId uuid, versioned and strict', () => {
    expect(LINK_ITEM_QUEUE).toBe('link-item');
    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: WS, itemId: ITEM };
    expect(LinkItemPayload.parse(payload)).toEqual(payload);
    expect(LinkItemPayload.safeParse({ ...payload, version: 2 }).success).toBe(false);
    expect(LinkItemPayload.safeParse({ version: JOB_PAYLOAD_VERSION, workspaceId: WS }).success).toBe(false);
    expect(LinkItemPayload.safeParse({ ...payload, itemId: 'TASK-1' }).success).toBe(false);
    expect(LinkItemPayload.safeParse({ ...payload, revision: 3 }).success).toBe(false);
  });
});

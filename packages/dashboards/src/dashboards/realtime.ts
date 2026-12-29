import { metric } from '../names.ts';
import { ANY_IS_BAD, bigNumber, delta, sel, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { L, SSE, UIDS, depth, link, spanRate, spans, sseOpen } from '../shared.ts';

const COLLAB = metric('physalis.collab.connections');
const DOC_OPS = metric('physalis.collab.doc_ops');
const collabOpen = `max(${COLLAB}${sel()}) or vector(0)`;
const DOC_OPS_QUEUE = `${L.queue}="doc-ops"`;

export const realtime: DashboardSpec = {
  uid: UIDS.realtime,
  title: 'Real time and collaboration',
  description: 'SSE real-time streams, the collaboration server connections, the operations applied to docs and the doc-ops queue.',
  rows: [
    {
      title: 'Now',
      cells: [
        bigNumber({ title: 'Open SSE streams', description: 'Tabs connected to real time (GET /api/events) right now.', unit: 'none', queries: [{ expr: sseOpen, legend: 'streams' }], sparkline: true, w: 5, h: 5 }),
        bigNumber({ title: 'Collab connections', description: 'Tabs with a doc open on the collaboration server right now (one per tab and doc).', unit: 'none', queries: [{ expr: collabOpen, legend: 'connections' }], sparkline: true, w: 5, h: 5 }),
        bigNumber({
          title: 'Operations applied',
          description: 'Doc operations (the MCP append_to_doc) applied by the collab in the chosen interval.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(DOC_OPS, '', '$__range', `${L.outcome}="applied"`)}) or vector(0)`, legend: 'applied', instant: true }],
          w: 5,
          h: 5,
        }),
        bigNumber({
          title: 'doc-ops waiting',
          description: 'Doc operations in the doc-ops queue waiting for the collab. If it only grows, the collab stopped draining.',
          unit: 'none',
          queries: [{ expr: `sum(${depth('created|retry', L.queue, DOC_OPS_QUEUE)}) or vector(0)`, legend: 'waiting' }],
          sparkline: true,
          links: [link.worker],
          w: 5,
          h: 5,
        }),
        bigNumber({
          title: 'Failed operations',
          description: 'Doc operations the collab could not apply in the chosen interval.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(DOC_OPS, '', '$__range', `${L.outcome}="failed"`)}) or vector(0)`, legend: 'failures', instant: true }],
          steps: ANY_IS_BAD,
          links: [link.logs],
          w: 4,
          h: 5,
        }),
      ],
    },
    {
      title: 'Over time',
      cells: [
        series({ title: 'SSE streams', description: 'Real-time streams open over time.', unit: 'none', queries: [{ expr: `max(${SSE}${sel()})`, legend: 'SSE streams' }], min: 0, w: 12, h: 8 }),
        series({ title: 'Collab connections', description: 'WebSocket connections with a doc open over time.', unit: 'none', queries: [{ expr: collabOpen, legend: 'connections' }], min: 0, w: 12, h: 8 }),
        series({
          title: 'Doc operations',
          description: 'Doc operations in each interval, applied or failed.',
          unit: 'none',
          queries: [{ expr: delta(DOC_OPS, L.outcome, '$__interval'), legend: '{{physalis_outcome}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No doc operation',
          w: 12,
          h: 8,
        }),
        series({
          title: 'doc-ops queue',
          description: 'Jobs of the doc-ops queue by state (created, retry, running, dead letter).',
          unit: 'none',
          queries: [{ expr: depth('.*', L.queueState, DOC_OPS_QUEUE), legend: '{{physalis_queue_state}}' }],
          min: 0,
          w: 12,
          h: 8,
        }),
        series({
          title: 'Database LISTEN and collab authentication',
          description: 'Connection attempts of the API LISTEN subscription (reconnects and sends resync) and the collab doc authentications, per second, from the trace metrics.',
          unit: 'ops',
          queries: [{ expr: spanRate('span_name, status_code', spans(['change_feed.connect', 'collab.authenticate', 'collab.store'])), legend: '{{span_name}} · {{status_code}}' }],
          noValue: 'No connection in the interval',
          w: 24,
          h: 7,
        }),
      ],
    },
  ],
};

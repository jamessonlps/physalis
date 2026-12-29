import { ALL_SPANS } from '../names.ts';
import { series, serviceMap } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { SPAN_ERROR, TRACES_OF_ROW, UIDS, spanQuantile, spanRate, spans, spanTable } from '../shared.ts';

const CORE = ['service=~"$service"', spans(ALL_SPANS)] as const;

export const operations: DashboardSpec = {
  uid: UIDS.operations,
  title: 'Core operations',
  description: 'The app operations (the SPAN_NAMES spans) from the metrics Tempo derives from the traces: the table by calls, error and p95, the trend of the most used and the slowest, and the service map. The Tempo metrics have no environment label.',
  serviceVariable: true,
  rows: [
    {
      title: 'Operations table',
      cells: [
        spanTable({
          title: 'Operations in the interval',
          description: 'Calls, error share and p95 of each core operation in the interval. Sort by the column you want and click a row to see its traces.',
          filters: CORE,
          w: 24,
          h: 14,
        }),
      ],
    },
    {
      title: 'Trend',
      cells: [
        series({
          title: 'The 10 most called operations',
          description: 'Calls per second of the 10 most used core operations.',
          unit: 'ops',
          queries: [{ expr: `topk(10, ${spanRate('service, span_name', ...CORE)})`, legend: '{{span_name}}' }],
          legendTable: true,
          w: 12,
          h: 9,
        }),
        series({
          title: 'The 10 slowest operations (p95)',
          description: '95% of the calls of each operation finished within this time; the 10 slowest.',
          unit: 's',
          queries: [{ expr: `topk(10, ${spanQuantile(0.95, 'span_name', '$__rate_interval', ...CORE)})`, legend: '{{span_name}}', exemplar: true }],
          legendTable: true,
          w: 12,
          h: 9,
        }),
        series({
          title: 'Errors by operation',
          description: 'Calls with an error per second, by operation. Only the ones that failed appear.',
          unit: 'ops',
          queries: [{ expr: spanRate('service, span_name', ...CORE, SPAN_ERROR), legend: '{{service}} · {{span_name}}' }],
          noValue: 'No error',
          dataLinks: [TRACES_OF_ROW],
          w: 24,
          h: 8,
        }),
      ],
    },
    {
      title: 'Service map',
      cells: [
        serviceMap({
          title: 'Service map',
          description: 'Who calls whom (browser, API, worker, collab, ops, Postgres), with the rate and the error share on each link, from the Tempo service graph.',
          unit: 'reqps',
          w: 24,
          h: 12,
        }),
      ],
    },
  ],
};

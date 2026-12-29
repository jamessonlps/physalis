import { histogram, metric } from '../names.ts';
import { SERVICE, bars, sel, series, shortService } from '../kit.ts';
import type { DashboardSpec, Step } from '../kit.ts';
import { API_MEMORY_IDLE, API_MEMORY_LOADED, EVENT_LOOP_LIMIT, L, UIDS, memoryBy } from '../shared.ts';

const HEAP = metric('v8js.memory.heap.used');
const DELAY_P99 = metric('nodejs.eventloop.delay.p99');
const UTILIZATION = metric('nodejs.eventloop.utilization');
const GC = histogram('v8js.gc.duration');

const API_MEMORY_STEPS: Step[] = [
  { value: null, color: 'green' },
  { value: API_MEMORY_IDLE, color: 'yellow' },
  { value: API_MEMORY_LOADED, color: 'red' },
];
const EVENT_LOOP_STEPS: Step[] = [
  { value: null, color: 'green' },
  { value: EVENT_LOOP_LIMIT, color: 'red' },
];

function perService(name: string, ...filters: readonly string[]): string {
  return shortService(`max by (service_name) (${name}${sel(SERVICE, ...filters)})`);
}

export const runtime: DashboardSpec = {
  uid: UIDS.runtime,
  title: 'Node runtime',
  description: 'Resident memory and heap by service (with the memory ceilings on the API), event loop delay and utilization and the time in GC. Each service shows its largest process.',
  serviceVariable: true,
  rows: [
    {
      title: 'Now',
      cells: [
        bars({
          title: 'Resident memory by service',
          description: 'The memory (RSS) right now of the largest process of each service.',
          unit: 'bytes',
          queries: [{ expr: memoryBy(SERVICE), legend: '{{service_name}}', instant: true }],
          min: 0,
          w: 12,
          h: 6,
        }),
        bars({
          title: 'Event loop delay (p99) by service',
          description: 'The p99 event loop delay right now. Red above 500 ms (the alert threshold): the process is stuck in synchronous work.',
          unit: 's',
          queries: [{ expr: perService(DELAY_P99), legend: '{{service_name}}', instant: true }],
          steps: EVENT_LOOP_STEPS,
          min: 0,
          max: 1,
          w: 12,
          h: 6,
        }),
      ],
    },
    {
      title: 'Memory',
      cells: [
        series({
          title: 'API resident memory',
          description: 'The API memory (RSS) with the memory ceilings: 175 MiB idle (yellow) and 190 MiB after load (red). The alert fires above 175 MiB for 15 min.',
          unit: 'bytes',
          queries: [{ expr: memoryBy('service_name="physalis-api"'), legend: '{{service_name}}' }],
          steps: API_MEMORY_STEPS,
          thresholdLines: true,
          min: 0,
          softMax: API_MEMORY_LOADED * 1.05,
          w: 12,
          h: 8,
        }),
        series({
          title: 'Resident memory by service',
          description: 'The memory (RSS) of the largest process of each service over time.',
          unit: 'bytes',
          queries: [{ expr: memoryBy(SERVICE), legend: '{{service_name}}' }],
          min: 0,
          w: 12,
          h: 8,
        }),
        series({
          title: 'Heap used by service',
          description: 'The V8 heap in use (all spaces added up) of the largest process of each service.',
          unit: 'bytes',
          queries: [{ expr: shortService(`max by (service_name) (sum by (service_name, instance) (${HEAP}${sel(SERVICE)}))`), legend: '{{service_name}}' }],
          min: 0,
          w: 12,
          h: 8,
        }),
        series({
          title: 'Heap by space',
          description: 'The heap in use by V8 space (new, old, code...), adding up the chosen services.',
          unit: 'bytes',
          queries: [{ expr: `sum by (${L.heapSpace}) (max by (service_name, ${L.heapSpace}) (${HEAP}${sel(SERVICE)}))`, legend: '{{v8js_heap_space_name}}' }],
          stacked: true,
          legendTable: true,
          min: 0,
          w: 12,
          h: 8,
        }),
      ],
    },
    {
      title: 'Event loop and GC',
      cells: [
        series({
          title: 'Event loop delay (p99)',
          description: 'The p99 event loop delay by service. The dashed line is the alert threshold (500 ms for 5 min).',
          unit: 's',
          queries: [{ expr: perService(DELAY_P99), legend: '{{service_name}}' }],
          steps: EVENT_LOOP_STEPS,
          thresholdLines: true,
          min: 0,
          w: 12,
          h: 8,
        }),
        series({
          title: 'Event loop utilization',
          description: 'Share of the time the event loop was busy. Close to 100% means a saturated process.',
          unit: 'percentunit',
          queries: [{ expr: perService(UTILIZATION), legend: '{{service_name}}' }],
          min: 0,
          max: 1,
          w: 12,
          h: 8,
        }),
        series({
          title: 'Time in GC',
          description: 'Share of the time spent in garbage collection, by service and GC type (minor, major, incremental).',
          unit: 'percentunit',
          queries: [{ expr: shortService(`sum by (service_name, ${L.gcType}) (rate(${GC.sum}${sel(SERVICE)}[$__rate_interval]))`), legend: '{{service_name}} · {{v8js_gc_type}}' }],
          legendTable: true,
          min: 0,
          w: 12,
          h: 8,
        }),
        series({
          title: 'GC pause p95',
          description: '95% of the garbage collection pauses finished within this time, by service.',
          unit: 's',
          queries: [{ expr: shortService(`histogram_quantile(0.95, sum by (le, service_name) (rate(${GC.bucket}${sel(SERVICE)}[$__rate_interval])))`), legend: '{{service_name}}' }],
          min: 0,
          w: 12,
          h: 8,
        }),
      ],
    },
  ],
};

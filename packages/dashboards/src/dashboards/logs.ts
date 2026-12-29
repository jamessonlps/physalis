import { logLines, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { UIDS } from '../shared.ts';

const STREAM = '{service_name=~"physalis-.*", service_name=~"$service", deployment_environment_name=~"$environment"}';

export const logs: DashboardSpec = {
  uid: UIDS.logs,
  title: 'Logs',
  description: 'The log volume by service and level and the latest error and warning lines. Open a line and use the trace_id to go to the trace.',
  serviceVariable: true,
  rows: [
    {
      title: 'Volume',
      cells: [
        series({
          title: 'Lines by service and level',
          description: 'Log lines in each interval, by service and level (info, warn, error).',
          unit: 'short',
          queries: [{ expr: `sum by (service_name, detected_level) (count_over_time(${STREAM} [$__interval]))`, legend: '{{service_name}} · {{detected_level}}', source: 'loki' }],
          bars: true,
          interval: '1m',
          legendTable: true,
          w: 24,
          h: 8,
        }),
      ],
    },
    {
      title: 'Errors and warnings',
      cells: [
        logLines({
          title: 'Latest errors',
          description: 'The lines at error and fatal level, newest first. The trace_id of each one leads to the trace.',
          unit: 'none',
          queries: [{ expr: `${STREAM} | detected_level=~"error|fatal"`, source: 'loki' }],
          noValue: 'No error in the interval',
          w: 24,
          h: 12,
        }),
        logLines({
          title: 'Latest warnings',
          description: 'The lines at warn level, newest first.',
          unit: 'none',
          queries: [{ expr: `${STREAM} | detected_level="warn"`, source: 'loki' }],
          noValue: 'No warning in the interval',
          w: 24,
          h: 10,
        }),
      ],
    },
    {
      title: 'All lines',
      collapsed: true,
      cells: [
        logLines({
          title: 'All lines',
          description: 'All the lines of the chosen services, newest first.',
          unit: 'none',
          queries: [{ expr: STREAM, source: 'loki' }],
          noValue: 'No line in the interval',
          w: 24,
          h: 14,
        }),
      ],
    },
  ],
};

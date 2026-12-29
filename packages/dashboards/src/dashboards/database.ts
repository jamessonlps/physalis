import { ALL_SPANS, DB_OPERATION, histogram, metric } from '../names.ts';
import { SERVICE, delta, sel, series, shortService } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { L, UIDS, link, spans, spanTable } from '../shared.ts';

const DB = histogram('db.client.operation.duration');
const CONNECTIONS = metric('db.client.connection.count');
const PENDING = metric('db.client.connection.pending_requests');

function operationName(expr: string): string {
  return `label_replace(${expr}, "${DB_OPERATION}", "$1", "${L.dbOperation}", "\\\\s*([A-Za-z]+)(?s:.*)")`;
}

export const database: DashboardSpec = {
  uid: UIDS.database,
  title: 'Database',
  description: 'Queries to Postgres through the pg instrumentation (volume, duration and errors by service and operation), the connection pool and the slowest core operations.',
  serviceVariable: true,
  rows: [
    {
      title: 'Queries',
      cells: [
        series({
          title: 'Queries per second by service',
          description: 'Queries to Postgres per second, by service.',
          unit: 'ops',
          queries: [{ expr: shortService(`sum by (service_name) (rate(${DB.count}${sel(SERVICE)}[$__rate_interval]))`), legend: '{{service_name}}' }],
          w: 12,
          h: 9,
        }),
        series({
          title: 'p95 duration by operation',
          description: '95% of the queries of each operation (SELECT, INSERT, UPDATE...) finished within this time, adding up the chosen services.',
          unit: 's',
          queries: [
            {
              expr: `histogram_quantile(0.95, sum by (le, ${DB_OPERATION}) (${operationName(`sum by (le, ${L.dbOperation}) (rate(${DB.bucket}${sel(SERVICE)}[$__rate_interval]))`)}))`,
              legend: '{{db_operation}}',
              exemplar: true,
            },
          ],
          legendTable: true,
          w: 12,
          h: 9,
        }),
        series({
          title: 'Database errors',
          description: 'Queries that failed in each interval, by error type (the SQLSTATE).',
          unit: 'none',
          queries: [{ expr: shortService(delta(DB.count, `service_name, ${L.errorType}`, '$__interval', SERVICE, `${L.errorType}!=""`)), legend: '{{service_name}} · {{error_type}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No database error',
          links: [link.logs],
          w: 12,
          h: 8,
        }),
        series({
          title: 'Connection pool',
          description: 'Pool connections by service and state (in use, idle) and the requests waiting for a connection. No data: the pg instrumentation of this version does not emit the pool metrics.',
          unit: 'none',
          queries: [
            { expr: shortService(`sum by (service_name, ${L.connectionState}) (max by (service_name, instance, ${L.connectionState}) (${CONNECTIONS}${sel(SERVICE)}))`), legend: '{{service_name}} · {{db_client_connection_state}}' },
            { expr: shortService(`sum by (service_name) (${PENDING}${sel(SERVICE)})`), legend: '{{service_name}} · waiting' },
          ],
          noValue: 'No pool metrics',
          w: 12,
          h: 8,
        }),
      ],
    },
    {
      title: 'Slowest operations',
      cells: [
        spanTable({
          title: 'Slowest core operations',
          description: 'The core operations (spans) in the interval, from the slowest (p95) to the fastest: this is where the database time shows up. Click a row to see the traces.',
          filters: ['service=~"$service"', spans(ALL_SPANS)],
          sortBy: 'p95',
          w: 24,
          h: 10,
        }),
      ],
    },
  ],
};

import { histogram } from '../names.ts';
import { bigNumber, delta, explore, grid, limits, logLines, quantile, rate, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { API_HTTP, HTTP, L, UIDS, http5xxRatio, httpP95, httpRate, link, namedRoute, spanQuantile } from '../shared.ts';

const CLIENT = histogram('http.client.request.duration');
const OUTGOING = [`${L.serverAddress}!="lgtm"`, 'service_name=~"physalis-.*"'] as const;
const API_SERVER_SPANS = ['service="physalis-api"', 'span_kind="SPAN_KIND_SERVER"', 'span_name!~"GET /health/.*|GET /events"'] as const;

export const apiHttp: DashboardSpec = {
  uid: UIDS.api,
  title: 'API and HTTP',
  description: 'Requests, errors and duration of the API by route (without the health probes), the slowest routes and the ones with the most errors, the exemplars up to the trace and the latest error lines.',
  rows: [
    {
      title: 'Summary',
      cells: [
        bigNumber({ title: 'Requests per second', description: 'Requests to the API, without the health probes.', unit: 'reqps', queries: [{ expr: httpRate, legend: 'requests' }], sparkline: true, decimals: 2, w: 8, h: 4 }),
        bigNumber({
          title: '5xx errors',
          description: 'Share of the requests that ended in 5xx. Red from 2% (the alert threshold).',
          unit: 'percentunit',
          queries: [{ expr: http5xxRatio, legend: '5xx' }],
          steps: limits(0.01, 0.02),
          sparkline: true,
          decimals: 1,
          links: [link.logs],
          w: 8,
          h: 4,
        }),
        bigNumber({ title: 'p95 duration', description: '95% of the requests finished within this time.', unit: 's', queries: [{ expr: httpP95, legend: 'p95' }], sparkline: true, w: 8, h: 4 }),
      ],
    },
    {
      title: 'By route',
      cells: [
        series({
          title: 'Requests by route',
          description: 'Requests per second of the 10 most used routes (the route as a template, never the raw path).',
          unit: 'reqps',
          queries: [{ expr: namedRoute(`topk(10, ${rate(HTTP.count, L.route, ...API_HTTP)})`), legend: '{{http_route}}' }],
          legendTable: true,
          w: 12,
          h: 9,
        }),
        series({
          title: 'p95 duration by route',
          description: '95% of the requests of each route (the 10 slowest) finished within this time.',
          unit: 's',
          queries: [{ expr: namedRoute(`topk(10, ${quantile(0.95, HTTP.bucket, L.route, ...API_HTTP)})`), legend: '{{http_route}}', exemplar: true }],
          legendTable: true,
          w: 12,
          h: 9,
        }),
        series({
          title: '5xx errors by route',
          description: 'Share of the requests of each route that ended in 5xx. Only the routes that failed appear; the dashed line is the alert threshold (2%).',
          unit: 'percentunit',
          queries: [
            {
              expr: namedRoute(`${rate(HTTP.count, L.route, ...API_HTTP, `${L.status}=~"5.."`)} / ${rate(HTTP.count, L.route, ...API_HTTP)}`),
              legend: '{{http_route}}',
            },
          ],
          steps: limits(0.01, 0.02),
          thresholdLines: true,
          noValue: 'No 5xx errors',
          w: 12,
          h: 9,
        }),
        series({
          title: 'Status distribution',
          description: 'Requests per second by response code.',
          unit: 'reqps',
          queries: [{ expr: rate(HTTP.count, L.status, ...API_HTTP), legend: '{{http_response_status_code}}' }],
          stacked: true,
          w: 12,
          h: 9,
        }),
      ],
    },
    {
      title: 'Where to look',
      cells: [
        grid({
          title: 'Slowest routes',
          description: 'The routes in the chosen interval, from the slowest (p95) to the fastest, with the volume.',
          unit: 's',
          queries: [
            { expr: namedRoute(quantile(0.95, HTTP.bucket, L.route, ...API_HTTP).replace('[$__rate_interval]', '[$__range]')), instant: true, table: true },
            { expr: namedRoute(quantile(0.5, HTTP.bucket, L.route, ...API_HTTP).replace('[$__rate_interval]', '[$__range]')), instant: true, table: true },
            { expr: namedRoute(delta(HTTP.count, L.route, '$__range', ...API_HTTP)), instant: true, table: true },
          ],
          columns: [
            { field: L.route, title: 'Route' },
            { field: 'Value #A', title: 'p95', unit: 's' },
            { field: 'Value #B', title: 'p50', unit: 's' },
            { field: 'Value #C', title: 'Requests', unit: 'none', decimals: 0 },
          ],
          sortBy: 'p95',
          w: 24,
          h: 10,
        }),
        grid({
          title: 'Routes with the most errors',
          description: 'Requests with a 4xx and 5xx response in the chosen interval, by route and status. 4xx is an error from the caller (validation, permission, not found); 5xx is an error from the API.',
          unit: 'none',
          queries: [{ expr: namedRoute(`${delta(HTTP.count, `${L.route}, ${L.status}`, '$__range', ...API_HTTP, `${L.status}=~"4..|5.."`)} > 0`), instant: true, table: true }],
          columns: [
            { field: L.route, title: 'Route' },
            { field: L.status, title: 'Status' },
            { field: 'Value', title: 'Requests', unit: 'none', decimals: 0 },
          ],
          sortBy: 'Requests',
          noValue: 'No errors in the interval',
          w: 24,
          h: 8,
        }),
      ],
    },
    {
      title: 'To the trace and the log',
      cells: [
        series({
          title: 'Request duration with exemplars',
          description: 'p95 per request, from the metrics Tempo derives from the traces. The points are exemplars: click one to open the trace of that request.',
          unit: 's',
          queries: [{ expr: spanQuantile(0.95, 'span_name', '$__rate_interval', ...API_SERVER_SPANS), legend: '{{span_name}}', exemplar: true }],
          legendTable: true,
          links: [explore('Slow API traces', 'tempo', '{resource.service.name="physalis-api" && kind=server && duration > 500ms}')],
          w: 12,
          h: 10,
        }),
        logLines({
          title: 'Latest API errors',
          description: 'The API log lines at error level. Open the line and use the trace_id to see the whole request.',
          unit: 'none',
          queries: [{ expr: '{service_name="physalis-api", deployment_environment_name=~"$environment"} | detected_level=~"error|fatal"', source: 'loki' }],
          noValue: 'No errors in the interval',
          links: [link.logs],
          w: 12,
          h: 10,
        }),
      ],
    },
    {
      title: 'Outgoing calls (AI providers and S3)',
      collapsed: true,
      cells: [
        series({
          title: 'Outgoing calls by destination',
          description: 'Requests per second that the services make outward (AI providers, S3), by destination and status.',
          unit: 'reqps',
          queries: [{ expr: rate(CLIENT.count, `${L.serverAddress}, ${L.status}`, ...OUTGOING), legend: '{{server_address}} · {{http_response_status_code}}' }],
          noValue: 'No outgoing calls',
          w: 12,
          h: 8,
        }),
        series({
          title: 'p95 duration of outgoing calls',
          description: '95% of the calls to each destination finished within this time.',
          unit: 's',
          queries: [{ expr: quantile(0.95, CLIENT.bucket, L.serverAddress, ...OUTGOING), legend: '{{server_address}}', exemplar: true }],
          noValue: 'No outgoing calls',
          w: 12,
          h: 8,
        }),
      ],
    },
  ],
};

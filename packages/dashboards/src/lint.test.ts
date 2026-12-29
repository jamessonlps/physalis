import { describe, expect, it } from 'vitest';
import { METRIC_CATALOG } from '@physalis/telemetry';
import { alertProvisioning, ALERTS, panelId } from './alerts.ts';
import { DASHBOARDS } from './catalog.ts';
import { checkPromQuery, duplicateUids, labelNames, lintAlerts, lintDashboard, panelsOf, seriesNames, spanNames } from './inspect.ts';
import { buildDashboard } from './kit.ts';

function asJson(value: unknown): Record<string, unknown> {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
  return Object.fromEntries(Object.entries(parsed));
}

const dashboards = DASHBOARDS.map((spec) => asJson(buildDashboard(spec)));
const alerts = asJson(alertProvisioning());

function prometheusQueries(): { where: string; expr: string; legend: string }[] {
  const found: { where: string; expr: string; legend: string }[] = [];
  for (const dashboard of dashboards) {
    for (const panel of panelsOf(dashboard)) {
      const targets: unknown = panel['targets'];
      for (const target of Array.isArray(targets) ? targets : []) {
        const t = asJson(target);
        const source = asJson(t['datasource'] ?? {});
        if (source['uid'] === 'prometheus') found.push({ where: `${String(dashboard['uid'])} / ${String(panel['title'])}`, expr: String(t['expr']), legend: String(t['legendFormat']) });
      }
    }
  }
  for (const spec of ALERTS) found.push({ where: `alert ${spec.title}`, expr: spec.expr, legend: '' });
  return found;
}

const PORTUGUESE = /(?<!\p{L})(?:\p{L}*[áàâãéêíóôõúç]\p{L}*|(?:de|da|dos|das|em|para|por|sem|com|não|nenhum|nenhuma|fila|filas|pedido|pedidos|serviço|serviços|falha|falhas|gasto|gastos|teto|esperando|quando|uma|mais|ainda|cada|dia|dias|hoje|painel|painéis|alerta|alertas|pela|pelo|pelas|pelos)(?!\p{L}))/giu;

function portugueseIn(text: string): string[] {
  return text.match(PORTUGUESE) ?? [];
}

function texts(value: unknown, key = ''): string[] {
  if (typeof value === 'string') return ['expr', 'query', 'uid'].includes(key) ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((item) => texts(item, key));
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([name, item]) => texts(item, name));
  return [];
}

describe('[dashboards:catalog] panels and alerts only use catalog metrics, SPAN_NAMES spans and the Tempo metrics', () => {
  it('[dashboards:catalog] every queried series comes from the name helper (METRIC_NAMES, automatic or Tempo) and every span from SPAN_NAMES', () => {
    const queries = prometheusQueries();
    expect(queries.length).toBeGreaterThan(100);
    expect(queries.flatMap((query) => checkPromQuery(query.where, query.expr, query.legend))).toEqual([]);
    const used = new Set(queries.flatMap((query) => seriesNames(query.expr)));
    for (const name of ['physalis_queue_jobs_total', 'http_server_request_duration_seconds_bucket', 'traces_spanmetrics_calls_total', 'process_memory_usage_bytes', 'physalis_backup_last_success_seconds']) {
      expect(used).toContain(name);
    }
  });

  it('[dashboards:catalog] an invented series, the Prometheus up and a span that does not exist are refused', () => {
    expect(checkPromQuery('test', 'sum(rate(physalis_tasks_total{deployment_environment_name=~"$environment"}[5m]))')).toEqual(['test: the series physalis_tasks_total is not in the catalog']);
    expect(checkPromQuery('test', 'up')).toEqual(['test: the series up is not in the catalog']);
    expect(checkPromQuery('test', 'sum(rate(traces_spanmetrics_calls_total{span_name=~"task\\\\.create|task\\\\.made-up"}[5m]))')).toEqual(['test: the span task.made-up is not in SPAN_NAMES']);
  });

  it('[dashboards:catalog] reading the queries separates series, function, label, window, variable and text', () => {
    const expr =
      'histogram_quantile(0.95, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket{deployment_environment_name=~"$environment", http_route!~"/x"}[$__rate_interval] offset 1h))) or vector(0) and on (job) time() - physalis_backup_last_success_seconds';
    expect(seriesNames(expr)).toEqual(['http_server_request_duration_seconds_bucket', 'physalis_backup_last_success_seconds']);
    expect(labelNames(`label_replace(${expr}, "service_name", "$1", "job", "(.*)")`, '{{ http_route }} · {{service_name}}')).toEqual(['deployment_environment_name', 'http_route', 'job', 'le', 'service_name']);
    expect(spanNames('x{span_name="a.b", span_name!~"c"}')).toEqual(['a.b']);
  });
});

describe('[dashboards:lint] panels and alerts', () => {
  it('[dashboards:lint] the 11 panels, with a unique and stable physalis-<name> uid, with no problem at all', () => {
    expect(dashboards.map((dashboard) => dashboard['uid'])).toEqual([
      'physalis-overview',
      'physalis-api-http',
      'physalis-brain-ai',
      'physalis-worker-queues',
      'physalis-database',
      'physalis-runtime',
      'physalis-realtime',
      'physalis-mcp',
      'physalis-backup',
      'physalis-operations',
      'physalis-logs',
    ]);
    expect(dashboards.flatMap(lintDashboard)).toEqual([]);
    expect(lintAlerts(alerts, dashboards)).toEqual([]);
    expect(duplicateUids([...dashboards.map((dashboard) => String(dashboard['uid'])), ...ALERTS.map((alert) => alert.uid)])).toEqual([]);
  });

  it('[dashboards:lint] every panel has a title, description, unit and data source; the environment variable is in all of them', () => {
    for (const dashboard of dashboards) {
      const panels = panelsOf(dashboard).filter((panel) => panel['type'] !== 'row');
      expect(panels.length).toBeGreaterThan(3);
      for (const panel of panels) {
        expect(String(panel['description']).length).toBeGreaterThan(10);
      }
    }
  });

  it('[dashboards:lint] the lint flags a uid outside the pattern, a panel without a description or unit, a data source from outside the list, a label outside the allowed list and a missing variable', () => {
    const broken = {
      uid: 'other',
      description: '',
      templating: { list: [] },
      panels: [
        { type: 'row', title: 'Row', panels: [{ type: 'stat', title: '', description: '', fieldConfig: { defaults: {} }, datasource: { uid: 'mysql' }, targets: [{ datasource: {}, expr: 'x' }] }] },
        {
          type: 'timeseries',
          title: 'By workspace',
          description: 'Description.',
          fieldConfig: { defaults: { unit: 's' } },
          datasource: { uid: 'prometheus' },
          targets: [{ datasource: { uid: 'prometheus' }, expr: 'sum by (workspace_id) (physalis_queue_jobs_total)', legendFormat: '{{workspace_id}}' }],
        },
        { type: 'alertlist', title: 'Alerts', description: 'The alerts.', fieldConfig: { defaults: { unit: 'none' } } },
      ],
    };
    expect(lintDashboard(broken)).toEqual([
      'other: uid outside the physalis-<name> pattern',
      'other: no description',
      'other: no environment variable',
      'other / (no title): no title',
      'other / (no title): no description',
      'other / (no title): no unit',
      'other / (no title): data source mysql outside prometheus, tempo and loki',
      'other / (no title): query with the source (none)',
      'other / By workspace: the label workspace_id is not in the allowed list',
    ]);
    expect(lintDashboard({ uid: 'physalis-x', description: 'd', templating: { list: [{ name: 'environment' }] }, panels: [{ type: 'logs', title: 'L', description: 'd', fieldConfig: { defaults: { unit: 'none' } } }] })).toEqual([
      'physalis-x / L: data source (none) outside prometheus, tempo and loki',
    ]);
  });

  it('[dashboards:lint] the alerts lint flags a uid outside the pattern, a missing summary, a missing action, a link to a nonexistent panel, a data source from outside the list and a series outside the catalog', () => {
    const broken = {
      groups: [
        {
          rules: [
            {
              uid: 'x',
              title: '',
              annotations: { __dashboardUid__: 'physalis-overview', __panelId__: '999' },
              data: [
                { datasourceUid: 'mysql' },
                { datasourceUid: 'prometheus', model: { expr: 'up' } },
                { datasourceUid: '__expr__' },
              ],
            },
            { uid: 'physalis-y', title: 'Y', annotations: { summary: 's', description: 'd', __dashboardUid__: 'physalis-missing', __panelId__: '1' }, data: [] },
          ],
        },
      ],
    };
    expect(lintAlerts(broken, dashboards)).toEqual([
      'alert (no title): uid outside the pattern',
      'alert (no title): no summary',
      'alert (no title): no action',
      'alert (no title): the link to the panel does not exist',
      'alert (no title): data source mysql',
      'alert (no title): the series up is not in the catalog',
      'alert Y: the link to the panel does not exist',
    ]);
    expect(duplicateUids(['a', 'b', 'a'])).toEqual(['a']);
  });

  it('[dashboards:lint] the 8 alerts of the design, in the Physalis folder, each with its threshold and the panel that shows the value', () => {
    expect(ALERTS.map((alert) => [alert.title, alert.above, alert.for, alert.noData])).toEqual([
      ['Backup late', 26 * 3600, '5m', 'NoData'],
      ['Backup failed', 0, '0s', 'OK'],
      ['5xx errors', 0.02, '10m', 'OK'],
      ['Dead letter', 0, '1m', 'OK'],
      ['Service gone', 0, '0s', 'OK'],
      ['AI spend', 0.8, '0s', 'OK'],
      ['API memory', 175 * 1024 * 1024, '15m', 'OK'],
      ['Event loop', 0.5, '5m', 'OK'],
    ]);
    expect(JSON.stringify(alerts)).toContain('"folder":"Physalis"');
    expect(() => panelId('physalis-overview', 'Does not exist')).toThrow('dashboard physalis-overview has no panel Does not exist');
    expect(() => panelId('physalis-missing', 'Services')).toThrow('has no panel');
  });
});

describe('[dashboards:english] the texts of the panels, the alerts and the metric descriptions are in English', () => {
  it('[dashboards:english] no text of the 11 panels, the 8 alerts or the metric catalog has accents or common Portuguese words', () => {
    const everything = [...dashboards.flatMap((dashboard) => texts(dashboard)), ...texts(alerts['groups']), ...Object.values(METRIC_CATALOG).map((metric) => metric.description)];
    expect(everything.length).toBeGreaterThan(300);
    expect(everything.flatMap((text) => portugueseIn(text).map((found) => `${found} in "${text}"`))).toEqual([]);
  });

  it('[dashboards:english] the detector catches a text in Portuguese, with its accent or its word, and lets an English text through', () => {
    expect(portugueseIn('Último backup sem dados')).toEqual(['Último', 'sem']);
    expect(portugueseIn('Requests per second, p95 by route')).toEqual([]);
    expect(portugueseIn('Physalis dashboards: the alerts are firing, no data yet')).toEqual([]);
  });
});

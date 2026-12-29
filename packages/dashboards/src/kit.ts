import type * as cog from '@grafana/grafana-foundation-sdk/cog';
import * as bargauge from '@grafana/grafana-foundation-sdk/bargauge';
import {
  BarGaugeDisplayMode,
  BarGaugeNamePlacement,
  BarGaugeValueMode,
  BigValueColorMode,
  BigValueGraphMode,
  BigValueTextMode,
  GraphDrawStyle,
  GraphThresholdsStyleConfigBuilder,
  GraphThresholdsStyleMode,
  LegendDisplayMode,
  LegendPlacement,
  LogsDedupStrategy,
  LogsSortOrder,
  ReduceDataOptionsBuilder,
  SortOrder,
  StackingConfigBuilder,
  StackingMode,
  TableCellDisplayMode,
  TableCellHeight,
  TableSortByFieldStateBuilder,
  TooltipDisplayMode,
  VizLegendOptionsBuilder,
  VizTooltipOptionsBuilder,
  VizOrientation,
} from '@grafana/grafana-foundation-sdk/common';
import {
  DashboardCursorSync,
  DashboardLinkBuilder,
  DashboardLinkType,
  FieldColorBuilder,
  FieldColorModeId,
  MappingType,
  PanelBuilder as GenericPanelBuilder,
  QueryVariableBuilder,
  RowBuilder,
  SpecialValueMatch,
  ThresholdsConfigBuilder,
  ThresholdsMode,
  TimePickerBuilder,
  VariableRefresh,
  VariableSort,
} from '@grafana/grafana-foundation-sdk/dashboard';
import type * as dashboard from '@grafana/grafana-foundation-sdk/dashboard';
import * as logs from '@grafana/grafana-foundation-sdk/logs';
import * as loki from '@grafana/grafana-foundation-sdk/loki';
import * as nodegraph from '@grafana/grafana-foundation-sdk/nodegraph';
import * as prometheus from '@grafana/grafana-foundation-sdk/prometheus';
import * as stat from '@grafana/grafana-foundation-sdk/stat';
import * as table from '@grafana/grafana-foundation-sdk/table';
import * as tempo from '@grafana/grafana-foundation-sdk/tempo';
import * as timeseries from '@grafana/grafana-foundation-sdk/timeseries';

export const PROMETHEUS = { type: 'prometheus', uid: 'prometheus' } as const;
export const TEMPO = { type: 'tempo', uid: 'tempo' } as const;
export const LOKI = { type: 'loki', uid: 'loki' } as const;

export const ENV = 'deployment_environment_name=~"$environment"';
export const SERVICE = 'service_name=~"$service"';

export function sel(...filters: readonly string[]): string {
  return `{${[ENV, ...filters].join(', ')}}`;
}

export function rate(series: string, by: string, ...filters: readonly string[]): string {
  return `sum by (${by}) (rate(${series}${sel(...filters)}[$__rate_interval]))`;
}

export function delta(series: string, by: string, window: string, ...filters: readonly string[]): string {
  return deltaOf(`${series}${sel(...filters)}`, by, window);
}

export function tsel(...filters: readonly string[]): string {
  return `{${filters.join(', ')}}`;
}

export function deltaOf(selector: string, by: string, window: string): string {
  const last = `sum by (${by}) (last_over_time(${selector}[${window}]))`;
  const start = `sum by (${by}) (${selector} offset ${window} and last_over_time(${selector}[${window}]))`;
  return `(${last} - (${start} or ${last} * 0))`;
}

export function quantile(q: number, bucket: string, by: string, ...filters: readonly string[]): string {
  const groups = by === '' ? 'le' : `le, ${by}`;
  return `histogram_quantile(${String(q)}, sum by (${groups}) (rate(${bucket}${sel(...filters)}[$__rate_interval])))`;
}

export function shortService(expr: string, labelName = 'service_name'): string {
  return `label_replace(${expr}, "${labelName}", "$1", "${labelName}", "physalis-(.*)")`;
}

export type Unit = string;

export interface Query {
  readonly expr: string;
  readonly legend?: string;
  readonly instant?: boolean;
  readonly table?: boolean;
  readonly exemplar?: boolean;
  readonly source?: 'prometheus' | 'loki';
}

const REF_IDS = 'ABCDEFGHIJ';

function refId(index: number): string {
  return REF_IDS.charAt(index);
}

function promTarget(query: Query, index: number): cog.Builder<cog.Dataquery> {
  if (query.source === 'loki') {
    const target = new loki.DataqueryBuilder().datasource(LOKI).refId(refId(index)).expr(query.expr);
    if (query.legend !== undefined) target.legendFormat(query.legend);
    return target;
  }
  const target = new prometheus.DataqueryBuilder().datasource(PROMETHEUS).refId(refId(index)).expr(query.expr).legendFormat(query.legend ?? '__auto');
  if (query.instant === true) target.instant();
  if (query.table === true) target.format(prometheus.PromQueryFormat.Table);
  if (query.exemplar === true) target.exemplar(true);
  return target;
}

export interface Step {
  readonly value: number | null;
  readonly color: string;
}

function thresholds(steps: readonly Step[] | undefined): cog.Builder<dashboard.ThresholdsConfig> {
  return new ThresholdsConfigBuilder().mode(ThresholdsMode.Absolute).steps([...(steps ?? [{ value: null, color: 'blue' }])]);
}

export function limits(warn: number, critical: number): Step[] {
  return [
    { value: null, color: 'green' },
    { value: warn, color: 'yellow' },
    { value: critical, color: 'red' },
  ];
}

export const ANY_IS_BAD: Step[] = [
  { value: null, color: 'green' },
  { value: 1, color: 'red' },
];

export interface Link {
  readonly title: string;
  readonly url: string;
}

export function toDashboard(title: string, uid: string): Link {
  return { title, url: `/d/${uid}?\${__url_time_range}&\${environment:queryparam}` };
}

export function explore(title: string, source: 'tempo' | 'loki', query: string): Link {
  const pane = {
    datasource: source,
    queries: [{ refId: 'A', datasource: source === 'tempo' ? TEMPO : LOKI, ...(source === 'tempo' ? { queryType: 'traceql' } : {}), query }],
    range: { from: '${__from}', to: '${__to}' },
  };
  const json = JSON.stringify({ a: pane });
  const encoded = json
    .split(/(\$\{[^}]+\})/)
    .map((part) => (part.startsWith('${') ? part : encodeURIComponent(part)))
    .join('');
  return { title, url: `/explore?schemaVersion=1&panes=${encoded}` };
}

function linkBuilders(links: readonly Link[] | undefined): DashboardLinkBuilder[] {
  return (links ?? []).map((link) => new DashboardLinkBuilder(link.title).type(DashboardLinkType.Link).url(link.url).targetBlank(false));
}

export interface PanelCommon {
  readonly title: string;
  readonly description: string;
  readonly unit: Unit;
  readonly queries: readonly Query[];
  readonly w: number;
  readonly h: number;
  readonly steps?: readonly Step[];
  readonly links?: readonly Link[];
  readonly dataLinks?: readonly Link[];
  readonly decimals?: number;
  readonly min?: number;
  readonly max?: number;
  readonly noValue?: string;
  readonly mappings?: readonly dashboard.ValueMapping[];
  readonly timeFrom?: string;
}

export interface Cell {
  readonly builder: cog.Builder<dashboard.Panel>;
  readonly w: number;
  readonly h: number;
}

interface CommonTarget<T> {
  title(title: string): T;
  description(description: string): T;
  unit(unit: string): T;
  datasource(ref: dashboard.DataSourceRef): T;
  withTarget(target: cog.Builder<cog.Dataquery>): T;
  thresholds(thresholds: cog.Builder<dashboard.ThresholdsConfig>): T;
  links(links: cog.Builder<dashboard.DashboardLink>[]): T;
  dataLinks(links: cog.Builder<dashboard.DashboardLink>[]): T;
  decimals(decimals: number): T;
  min(min: number): T;
  max(max: number): T;
  noValue(noValue: string): T;
  mappings(mappings: dashboard.ValueMapping[]): T;
  timeFrom(timeFrom: string): T;
  hideTimeOverride(hideTimeOverride: boolean): T;
}

function apply<T extends CommonTarget<T>>(builder: T, spec: PanelCommon): T {
  const source = spec.queries.some((query) => query.source === 'loki') ? LOKI : PROMETHEUS;
  builder.title(spec.title).description(spec.description).unit(spec.unit).datasource(source).thresholds(thresholds(spec.steps)).noValue(spec.noValue ?? 'No data');
  spec.queries.forEach((query, index) => builder.withTarget(promTarget(query, index)));
  if (spec.links !== undefined) builder.links(linkBuilders(spec.links));
  if (spec.dataLinks !== undefined) builder.dataLinks(linkBuilders(spec.dataLinks));
  if (spec.decimals !== undefined) builder.decimals(spec.decimals);
  if (spec.min !== undefined) builder.min(spec.min);
  if (spec.max !== undefined) builder.max(spec.max);
  if (spec.mappings !== undefined) builder.mappings([...spec.mappings]);
  if (spec.timeFrom !== undefined) builder.timeFrom(spec.timeFrom).hideTimeOverride(true);
  return builder;
}

export interface SeriesSpec extends PanelCommon {
  readonly bars?: boolean;
  readonly stacked?: boolean;
  readonly thresholdLines?: boolean;
  readonly legendTable?: boolean;
  readonly softMax?: number;
  readonly interval?: string;
}

export function series(spec: SeriesSpec): Cell {
  const legend = new VizLegendOptionsBuilder().showLegend(true);
  if (spec.legendTable === true) legend.displayMode(LegendDisplayMode.Table).placement(LegendPlacement.Right).calcs(spec.bars === true ? ['sum'] : ['mean', 'max']);
  else legend.displayMode(LegendDisplayMode.List).placement(LegendPlacement.Bottom).calcs([]);
  const builder = apply(new timeseries.PanelBuilder(), spec)
    .legend(legend)
    .tooltip(new VizTooltipOptionsBuilder().mode(TooltipDisplayMode.Multi).sort(SortOrder.Descending))
    .colorScheme(new FieldColorBuilder().mode(FieldColorModeId.PaletteClassic))
    .lineWidth(2)
    .fillOpacity(spec.bars === true ? 80 : 10)
    .spanNulls(false)
    .thresholdsStyle(new GraphThresholdsStyleConfigBuilder().mode(spec.thresholdLines === true ? GraphThresholdsStyleMode.Dashed : GraphThresholdsStyleMode.Off));
  if (spec.bars === true) builder.drawStyle(GraphDrawStyle.Bars);
  if (spec.stacked === true || spec.bars === true) builder.stacking(new StackingConfigBuilder().mode(StackingMode.Normal));
  if (spec.interval !== undefined) builder.interval(spec.interval);
  if (spec.softMax !== undefined) builder.axisSoftMax(spec.softMax);
  return { builder, w: spec.w, h: spec.h };
}

export interface StatSpec extends PanelCommon {
  readonly sparkline?: boolean;
  readonly background?: boolean;
  readonly showName?: boolean;
}

export function bigNumber(spec: StatSpec): Cell {
  const colored = spec.steps !== undefined;
  const builder = apply(new stat.PanelBuilder(), spec)
    .reduceOptions(new ReduceDataOptionsBuilder().calcs(['lastNotNull']).values(false))
    .graphMode(spec.sparkline === true ? BigValueGraphMode.Area : BigValueGraphMode.None)
    .colorMode(colored ? (spec.background === true ? BigValueColorMode.Background : BigValueColorMode.Value) : BigValueColorMode.None)
    .textMode(spec.showName === true ? BigValueTextMode.ValueAndName : BigValueTextMode.Value)
    .orientation(VizOrientation.Auto)
    .colorScheme(new FieldColorBuilder().mode(colored ? FieldColorModeId.Thresholds : FieldColorModeId.Fixed).fixedColor('text'));
  return { builder, w: spec.w, h: spec.h };
}

export function bars(spec: PanelCommon): Cell {
  const builder = apply(new bargauge.PanelBuilder(), spec)
    .reduceOptions(new ReduceDataOptionsBuilder().calcs(['lastNotNull']).values(false))
    .displayMode(BarGaugeDisplayMode.Basic)
    .valueMode(BarGaugeValueMode.Color)
    .namePlacement(BarGaugeNamePlacement.Left)
    .showUnfilled(true)
    .orientation(VizOrientation.Horizontal)
    .colorScheme(new FieldColorBuilder().mode(FieldColorModeId.Thresholds));
  return { builder, w: spec.w, h: spec.h };
}

export interface TableColumn {
  readonly field: string;
  readonly title: string;
  readonly unit?: Unit;
  readonly steps?: readonly Step[];
  readonly decimals?: number;
}

export interface TableSpec extends PanelCommon {
  readonly columns: readonly TableColumn[];
  readonly sortBy: string;
}

export function grid(spec: TableSpec): Cell {
  const builder = apply(new table.PanelBuilder(), { ...spec, steps: [{ value: null, color: 'text' }] })
    .withTransformation({ id: 'merge', options: {} })
    .withTransformation({
      id: 'organize',
      options: {
        excludeByName: { Time: true },
        renameByName: Object.fromEntries(spec.columns.map((column) => [column.field, column.title])),
        indexByName: Object.fromEntries(spec.columns.map((column, index) => [column.field, index])),
      },
    })
    .sortBy([new TableSortByFieldStateBuilder().displayName(spec.sortBy).desc(true)])
    .cellHeight(TableCellHeight.Sm)
    .colorScheme(new FieldColorBuilder().mode(FieldColorModeId.Thresholds));
  for (const column of spec.columns) {
    const properties: dashboard.DynamicConfigValue[] = [];
    if (column.unit !== undefined) properties.push({ id: 'unit', value: column.unit });
    if (column.decimals !== undefined) properties.push({ id: 'decimals', value: column.decimals });
    if (column.steps !== undefined) {
      properties.push({ id: 'thresholds', value: { mode: ThresholdsMode.Absolute, steps: column.steps } });
      properties.push({ id: 'custom.cellOptions', value: { type: TableCellDisplayMode.ColorText } });
    }
    if (properties.length > 0) builder.overrideByName(column.title, properties);
  }
  return { builder, w: spec.w, h: spec.h };
}

export function logLines(spec: PanelCommon): Cell {
  const builder = apply(new logs.PanelBuilder(), spec)
    .showTime(true)
    .showLabels(false)
    .showCommonLabels(false)
    .wrapLogMessage(true)
    .prettifyLogMessage(false)
    .enableLogDetails(true)
    .sortOrder(LogsSortOrder.Descending)
    .dedupStrategy(LogsDedupStrategy.None);
  return { builder, w: spec.w, h: spec.h };
}

export function alertList(spec: Omit<PanelCommon, 'queries'>): Cell {
  const builder = new GenericPanelBuilder()
    .type('alertlist')
    .title(spec.title)
    .description(spec.description)
    .unit(spec.unit)
    .links(linkBuilders(spec.links))
    .options({
      viewMode: 'list',
      groupMode: 'default',
      groupBy: [],
      maxItems: 20,
      sortOrder: 1,
      dashboardAlerts: false,
      alertName: '',
      alertInstanceLabelFilter: '',
      datasource: 'grafana',
      showInactiveAlerts: false,
      stateFilter: { firing: true, pending: true, noData: true, normal: false, error: true, recovering: true },
    });
  return { builder, w: spec.w, h: spec.h };
}

export function serviceMap(spec: Omit<PanelCommon, 'queries'>): Cell {
  const builder = new nodegraph.PanelBuilder()
    .title(spec.title)
    .description(spec.description)
    .unit(spec.unit)
    .datasource(TEMPO)
    .links(linkBuilders(spec.links))
    .withTarget(new tempo.DataqueryBuilder().datasource(TEMPO).refId('A').queryType(tempo.TempoQueryType.ServiceMap).query(''));
  return { builder, w: spec.w, h: spec.h };
}

export function nullAs(text: string, color: string): dashboard.ValueMapping {
  return { type: MappingType.SpecialValue, options: { match: SpecialValueMatch.Null, result: { text, color } } };
}

export function valueText(map: Record<string, { readonly text: string; readonly color: string }>): dashboard.ValueMapping {
  return {
    type: MappingType.ValueToText,
    options: Object.fromEntries(Object.entries(map).map(([value, result], index) => [value, { ...result, index }])),
  };
}

export interface Row {
  readonly title: string;
  readonly collapsed?: boolean;
  readonly cells: readonly Cell[];
}

export interface DashboardSpec {
  readonly uid: string;
  readonly title: string;
  readonly description: string;
  readonly serviceVariable?: boolean;
  readonly rows: readonly Row[];
}

export const UID_PREFIX = 'physalis-';
export const TAG = 'physalis';

function environmentVariable(): QueryVariableBuilder {
  return new QueryVariableBuilder('environment')
    .label('Environment')
    .description('dev or production: the deployment.environment.name of the services.')
    .datasource(PROMETHEUS)
    .query('label_values(process_memory_usage_bytes, deployment_environment_name)')
    .refresh(VariableRefresh.OnTimeRangeChanged)
    .sort(VariableSort.AlphabeticalAsc)
    .includeAll(true)
    .allValue('.*')
    .multi(false)
    .current({ text: 'All', value: '$__all' });
}

function serviceVariable(): QueryVariableBuilder {
  return new QueryVariableBuilder('service')
    .label('Service')
    .description('The services that send telemetry: api, worker, collab and ops.')
    .datasource(PROMETHEUS)
    .query('label_values(process_memory_usage_bytes{deployment_environment_name=~"$environment"}, service_name)')
    .refresh(VariableRefresh.OnTimeRangeChanged)
    .sort(VariableSort.AlphabeticalAsc)
    .includeAll(true)
    .allValue('.*')
    .multi(true)
    .current({ text: ['All'], value: ['$__all'] });
}

const EXPLORE_TRACES = explore('Explore traces', 'tempo', '{resource.service.name=~"physalis-.*"}');
const EXPLORE_LOGS = explore('Explore logs', 'loki', '{service_name=~"physalis-.*"}');

export interface DashboardJson {
  readonly annotations: Record<string, never>;
  readonly description: string;
  readonly editable: false;
  readonly fiscalYearStartMonth: 0;
  readonly graphTooltip: DashboardCursorSync;
  readonly id: null;
  readonly links: dashboard.DashboardLink[];
  readonly panels: (dashboard.Panel | dashboard.RowPanel)[];
  readonly refresh: string;
  readonly schemaVersion: 42;
  readonly tags: string[];
  readonly templating: { readonly list: dashboard.VariableModel[] };
  readonly time: { readonly from: string; readonly to: string };
  readonly timepicker: dashboard.TimePickerConfig;
  readonly timezone: 'browser';
  readonly title: string;
  readonly uid: string;
}

export function buildDashboard(spec: DashboardSpec): DashboardJson {
  const variables = [environmentVariable(), ...(spec.serviceVariable === true ? [serviceVariable()] : [])];
  const links = [
    new DashboardLinkBuilder('Physalis dashboards').type(DashboardLinkType.Dashboards).tags([TAG]).asDropdown(true).keepTime(true).includeVars(true),
    new DashboardLinkBuilder(EXPLORE_TRACES.title).type(DashboardLinkType.Link).url(EXPLORE_TRACES.url).icon('external link'),
    new DashboardLinkBuilder(EXPLORE_LOGS.title).type(DashboardLinkType.Link).url(EXPLORE_LOGS.url).icon('external link'),
  ].map((link) => {
    const built = link.build();
    delete built.placement;
    return built;
  });
  return {
    annotations: {},
    description: spec.description,
    editable: false,
    fiscalYearStartMonth: 0,
    graphTooltip: DashboardCursorSync.Crosshair,
    id: null,
    links,
    panels: layout(spec.rows),
    refresh: '1m',
    schemaVersion: 42,
    tags: [TAG],
    templating: { list: variables.map((variable) => variable.build()) },
    time: { from: 'now-6h', to: 'now' },
    timepicker: new TimePickerBuilder().refreshIntervals(['30s', '1m', '5m', '15m', '1h']).build(),
    timezone: 'browser',
    title: spec.title,
    uid: spec.uid,
  };
}

function layout(rows: readonly Row[]): (dashboard.Panel | dashboard.RowPanel)[] {
  const panels: (dashboard.Panel | dashboard.RowPanel)[] = [];
  let id = 1;
  let y = 0;
  for (const spec of rows) {
    const row = new RowBuilder(spec.title).collapsed(spec.collapsed === true).build();
    row.id = id++;
    row.gridPos = { x: 0, y: y++, w: 24, h: 1 };
    const top = y;
    let x = 0;
    let rowHeight = 0;
    const children = spec.cells.map((cell) => {
      if (x + cell.w > 24) {
        x = 0;
        y += rowHeight;
        rowHeight = 0;
      }
      const panel = cell.builder.build();
      panel.id = id++;
      panel.gridPos = { x, y, w: cell.w, h: cell.h };
      delete panel.repeatDirection;
      x += cell.w;
      rowHeight = Math.max(rowHeight, cell.h);
      return panel;
    });
    y += rowHeight;
    if (row.collapsed) {
      y = top;
      panels.push({ ...row, panels: children });
    } else {
      panels.push(row, ...children);
    }
  }
  return panels;
}

import { SPAN_NAMES } from '@physalis/telemetry';
import { allowedLabels, DERIVED_LABELS, knownSeries } from './names.ts';

const PROMQL_WORDS = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'offset', 'and', 'or', 'unless', 'bool']);

function blankStrings(expr: string): string {
  return expr.replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

export function seriesNames(expr: string): string[] {
  const bare = blankStrings(expr)
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, ' ')
    .replace(/\$\{[^}]*\}|\$\w+/g, ' ');
  const names = new Set<string>();
  for (const match of bare.matchAll(/(?<![\w.])([A-Za-z_:][\w:]*)(\s*\()?/g)) {
    const [, name = '', call] = match;
    if (call === undefined && !PROMQL_WORDS.has(name)) names.add(name);
  }
  return [...names].sort();
}

export function labelNames(expr: string, legend = ''): string[] {
  const names = new Set<string>();
  const blank = blankStrings(expr);
  for (const [, selector = ''] of blank.matchAll(/\{([^}]*)\}/g)) {
    for (const [, name = ''] of selector.matchAll(/([A-Za-z_]\w*)\s*(?:=~|!~|!=|=)/g)) names.add(name);
  }
  for (const [, list = ''] of blank.matchAll(/\b(?:by|without|on|ignoring|group_left|group_right)\s*\(([^)]*)\)/g)) {
    for (const name of list.split(',').map((item) => item.trim())) if (name !== '') names.add(name);
  }
  for (const [, target = '', source = ''] of expr.matchAll(/,\s*"(\w+)",\s*"[^"]*",\s*"(\w+)",\s*"/g)) {
    names.add(target);
    names.add(source);
  }
  for (const [, name = ''] of legend.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) names.add(name);
  return [...names].sort();
}

export function spanNames(expr: string): string[] {
  const names = new Set<string>();
  for (const [, values = ''] of expr.matchAll(/span_name=~?"([^"]*)"/g)) {
    for (const value of values.split('|')) names.add(value.replaceAll('\\\\.', '.'));
  }
  return [...names].sort();
}

const KNOWN_SPANS: ReadonlySet<string> = new Set(Object.values(SPAN_NAMES));
const DATASOURCES = new Set(['prometheus', 'tempo', 'loki']);

export function checkPromQuery(where: string, expr: string, legend = ''): string[] {
  const problems: string[] = [];
  const series = knownSeries();
  const labels = allowedLabels();
  for (const name of seriesNames(expr)) if (!series.has(name)) problems.push(`${where}: the series ${name} is not in the catalog`);
  for (const name of labelNames(expr, legend)) {
    if (!labels.has(name) && !DERIVED_LABELS.includes(name)) problems.push(`${where}: the label ${name} is not in the allowed list`);
  }
  for (const name of spanNames(expr)) if (!KNOWN_SPANS.has(name)) problems.push(`${where}: the span ${name} is not in SPAN_NAMES`);
  return problems;
}

interface JsonObject {
  readonly [key: string]: unknown;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objects(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function child(value: JsonObject, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) current = isObject(current) ? current[key] : undefined;
  return current;
}

export function panelsOf(dashboard: JsonObject): JsonObject[] {
  return objects(dashboard['panels']).flatMap((panel) => [panel, ...objects(panel['panels'])]);
}

export function lintDashboard(dashboard: JsonObject): string[] {
  const uid = text(dashboard['uid']);
  const problems: string[] = [];
  if (!/^physalis-[a-z-]+$/.test(uid)) problems.push(`${uid}: uid outside the physalis-<name> pattern`);
  if (text(dashboard['description']) === '') problems.push(`${uid}: no description`);
  if (!objects(child(dashboard, 'templating', 'list')).some((variable) => variable['name'] === 'environment')) problems.push(`${uid}: no environment variable`);
  for (const panel of panelsOf(dashboard)) {
    if (panel['type'] === 'row') continue;
    const where = `${uid} / ${text(panel['title']) || '(no title)'}`;
    if (text(panel['title']) === '') problems.push(`${where}: no title`);
    if (text(panel['description']) === '') problems.push(`${where}: no description`);
    if (text(child(panel, 'fieldConfig', 'defaults', 'unit')) === '') problems.push(`${where}: no unit`);
    const source = text(child(panel, 'datasource', 'uid'));
    if (panel['type'] !== 'alertlist' && !DATASOURCES.has(source)) problems.push(`${where}: data source ${source || '(none)'} outside prometheus, tempo and loki`);
    for (const target of objects(panel['targets'])) {
      const targetSource = text(child(target, 'datasource', 'uid'));
      if (!DATASOURCES.has(targetSource)) problems.push(`${where}: query with the source ${targetSource || '(none)'}`);
      if (targetSource === 'prometheus') problems.push(...checkPromQuery(where, text(target['expr']), text(target['legendFormat'])));
    }
  }
  return problems;
}

export function lintAlerts(provisioning: JsonObject, dashboards: readonly JsonObject[]): string[] {
  const problems: string[] = [];
  for (const group of objects(provisioning['groups'])) {
    for (const rule of objects(group['rules'])) {
      const where = `alert ${text(rule['title']) || '(no title)'}`;
      if (!/^physalis-[a-z0-9-]+$/.test(text(rule['uid']))) problems.push(`${where}: uid outside the pattern`);
      if (text(child(rule, 'annotations', 'summary')) === '') problems.push(`${where}: no summary`);
      if (text(child(rule, 'annotations', 'description')) === '') problems.push(`${where}: no action`);
      const target = dashboards.find((dashboard) => dashboard['uid'] === child(rule, 'annotations', '__dashboardUid__'));
      const panelId = Number(child(rule, 'annotations', '__panelId__'));
      if (target === undefined || !panelsOf(target).some((panel) => panel['id'] === panelId)) problems.push(`${where}: the link to the panel does not exist`);
      for (const query of objects(rule['data'])) {
        const source = text(query['datasourceUid']);
        if (source === 'prometheus') problems.push(...checkPromQuery(where, text(child(query, 'model', 'expr'))));
        else if (source !== '__expr__') problems.push(`${where}: data source ${source}`);
      }
    }
  }
  return problems;
}

export function duplicateUids(uids: readonly string[]): string[] {
  return uids.filter((uid, index) => uids.indexOf(uid) !== index);
}

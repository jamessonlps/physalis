import { alertProvisioning } from './alerts.ts';
import { DASHBOARDS } from './catalog.ts';
import { UID_PREFIX, buildDashboard } from './kit.ts';

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const entries = new Map(Object.entries(value));
    return Object.fromEntries([...entries.keys()].sort().map((key) => [key, sortKeys(entries.get(key))]));
  }
  return value;
}

export function stableJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

export function generatedFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const spec of DASHBOARDS) files.set(`dashboards/${spec.uid.slice(UID_PREFIX.length)}.json`, stableJson(buildDashboard(spec)));
  files.set('alerting/physalis.json', stableJson(alertProvisioning()));
  return files;
}

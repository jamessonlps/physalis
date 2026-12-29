import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedFiles, stableJson } from './generate.ts';
import { bigNumber, buildDashboard, explore, series } from './kit.ts';

const ROOT = join(import.meta.dirname, '../../../infra/observability/grafana');

describe('[dashboards:generated-check] the generator is deterministic and the committed JSON matches the generated one', () => {
  it('[dashboards:generated-check] two generations give the same files, byte for byte: the 11 panels and the alerts', () => {
    const first = generatedFiles();
    const second = generatedFiles();
    expect([...first.keys()].sort()).toEqual([
      'alerting/physalis.json',
      'dashboards/api-http.json',
      'dashboards/backup.json',
      'dashboards/brain-ai.json',
      'dashboards/database.json',
      'dashboards/logs.json',
      'dashboards/mcp.json',
      'dashboards/operations.json',
      'dashboards/overview.json',
      'dashboards/realtime.json',
      'dashboards/runtime.json',
      'dashboards/worker-queues.json',
    ]);
    expect(second).toEqual(first);
  });

  it('[dashboards:generated-check] the files in infra/observability/grafana are exactly the generated ones, no more and no less', async () => {
    const files = generatedFiles();
    const onDisk = [
      ...(await readdir(join(ROOT, 'dashboards'))).map((name) => `dashboards/${name}`),
      ...(await readdir(join(ROOT, 'alerting'))).map((name) => `alerting/${name}`),
    ].sort();
    expect(onDisk).toEqual([...files.keys()].sort());
    for (const [path, content] of files) expect(await readFile(join(ROOT, path), 'utf8'), path).toBe(content);
  });

  it('[dashboards:generated-check] the stable JSON sorts the keys at every level, with two spaces and a line break at the end', () => {
    expect(stableJson({ b: 1, a: [{ d: 2, c: null }], e: undefined })).toBe('{\n  "a": [\n    {\n      "c": null,\n      "d": 2\n    }\n  ],\n  "b": 1\n}\n');
  });
});

describe('the panel layout', () => {
  const cell = (title: string, w: number) => bigNumber({ title, description: 'd', unit: 'none', queries: [{ expr: 'process_memory_usage_bytes' }], w, h: 4 });

  it('wraps the line at 24 columns, opens the row with the panels after it and keeps them inside the collapsed row (which takes only the title)', () => {
    const built = buildDashboard({
      uid: 'physalis-test',
      title: 'Test',
      description: 'd',
      rows: [
        { title: 'Open', cells: [cell('A', 16), cell('B', 16)] },
        { title: 'Collapsed', collapsed: true, cells: [cell('C', 24)] },
        { title: 'After', cells: [series({ title: 'D', description: 'd', unit: 's', queries: [{ expr: 'x' }], w: 24, h: 6, softMax: 2 })] },
      ],
    });
    const summary = built.panels.map((panel) => [panel.type, panel.title, panel.id, panel.gridPos, 'panels' in panel ? panel.panels.length : '-']);
    expect(summary).toEqual([
      ['row', 'Open', 1, { x: 0, y: 0, w: 24, h: 1 }, 0],
      ['stat', 'A', 2, { x: 0, y: 1, w: 16, h: 4 }, '-'],
      ['stat', 'B', 3, { x: 0, y: 5, w: 16, h: 4 }, '-'],
      ['row', 'Collapsed', 4, { x: 0, y: 9, w: 24, h: 1 }, 1],
      ['row', 'After', 6, { x: 0, y: 10, w: 24, h: 1 }, 0],
      ['timeseries', 'D', 7, { x: 0, y: 11, w: 24, h: 6 }, '-'],
    ]);
    expect(built.links.map((link) => [link.title, 'placement' in link])).toEqual([
      ['Physalis dashboards', false],
      ['Explore traces', false],
      ['Explore logs', false],
    ]);
    expect(built.templating.list.map((variable) => variable.name)).toEqual(['environment']);
  });

  it('the link to Explore encodes the query and leaves the Grafana variables as they are', () => {
    const link = explore('Traces', 'tempo', '{name="${__data.fields.Operation}"}');
    expect(link.url).toContain('${__data.fields.Operation}');
    expect(link.url).toContain('${__from}');
    expect(link.url.startsWith('/explore?schemaVersion=1&panes=%7B%22a%22')).toBe(true);
    expect(decodeURIComponent(link.url.replaceAll('${', '%24%7B').replaceAll('}', '%7D'))).toContain('"queryType":"traceql"');
  });
});

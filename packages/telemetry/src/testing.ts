import { metrics } from '@opentelemetry/api';
import { MeterProvider, MetricReader } from '@opentelemetry/sdk-metrics';
import { metricViews } from './metric-views.ts';
import { metricNames, metricPoints } from './recording-exporters.ts';
import type { MetricPoint } from './recording-exporters.ts';

class InMemoryReader extends MetricReader {
  protected onShutdown(): Promise<void> {
    return Promise.resolve();
  }

  protected onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

export interface MetricsSnapshot {
  names(): string[];
  points(name: string): MetricPoint[];
  total(name: string, match?: Readonly<Record<string, unknown>>): number;
}

export interface InstalledMetrics {
  collect(): Promise<MetricsSnapshot>;
  reset(): void;
  dispose(): Promise<void>;
}

export function installMetrics(): InstalledMetrics {
  const build = () => {
    const reader = new InMemoryReader();
    const provider = new MeterProvider({ readers: [reader], views: metricViews() });
    metrics.disable();
    metrics.setGlobalMeterProvider(provider);
    return { reader, provider };
  };
  let current = build();

  return {
    async collect() {
      const { resourceMetrics } = await current.reader.collect();
      return {
        names: () => metricNames(resourceMetrics),
        points: (name) => metricPoints(resourceMetrics, name),
        total: (name, match = {}) =>
          metricPoints(resourceMetrics, name)
            .filter((point) => Object.entries(match).every(([key, value]) => point.attributes[key] === value))
            .reduce((sum, point) => sum + Number(point.value ?? point.count), 0),
      };
    },
    reset() {
      void current.provider.shutdown();
      current = build();
    },
    async dispose() {
      await current.provider.forceFlush();
      await current.provider.shutdown();
      metrics.disable();
    },
  };
}

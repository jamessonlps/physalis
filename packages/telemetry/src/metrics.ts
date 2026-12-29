import { metrics } from '@opentelemetry/api';
import type { Attributes, Counter, Gauge, Histogram, MeterProvider, UpDownCounter } from '@opentelemetry/api';
import { METRIC_CATALOG } from './metric-names.ts';
import type { MetricName, MetricNameOf } from './metric-names.ts';

const METER_NAME = '@physalis/telemetry';

export type MetricAttributes = Readonly<Record<string, string | number | boolean | undefined>>;

export interface MetricObservation {
  readonly value: number;
  readonly attributes?: MetricAttributes;
}

export type MetricObserver = () => Iterable<MetricObservation> | Promise<Iterable<MetricObservation>>;

export interface MetricRegistration {
  stop(): void;
}

function definedAttributes(attributes: MetricAttributes | undefined): Attributes | undefined {
  if (attributes === undefined) return undefined;
  const defined: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) defined[key] = value;
  }
  return defined;
}

class Instruments {
  private provider: MeterProvider | undefined;
  private readonly counters = new Map<MetricName, Counter>();
  private readonly upDownCounters = new Map<MetricName, UpDownCounter>();
  private readonly histograms = new Map<MetricName, Histogram>();
  private readonly gauges = new Map<MetricName, Gauge>();

  private meter() {
    const current = metrics.getMeterProvider();
    if (current !== this.provider) {
      this.provider = current;
      this.counters.clear();
      this.upDownCounters.clear();
      this.histograms.clear();
      this.gauges.clear();
    }
    return current.getMeter(METER_NAME);
  }

  add(name: MetricNameOf<'counter' | 'up_down_counter'>, value: number, attributes?: MetricAttributes): void {
    const meter = this.meter();
    const { unit, description, kind } = METRIC_CATALOG[name];
    if (kind === 'counter') {
      let counter = this.counters.get(name);
      if (counter === undefined) {
        counter = meter.createCounter(name, { unit, description });
        this.counters.set(name, counter);
      }
      counter.add(value, definedAttributes(attributes));
      return;
    }
    let upDown = this.upDownCounters.get(name);
    if (upDown === undefined) {
      upDown = meter.createUpDownCounter(name, { unit, description });
      this.upDownCounters.set(name, upDown);
    }
    upDown.add(value, definedAttributes(attributes));
  }

  record(name: MetricNameOf<'histogram'>, value: number, attributes?: MetricAttributes): void {
    const meter = this.meter();
    let histogram = this.histograms.get(name);
    if (histogram === undefined) {
      const { unit, description, buckets } = METRIC_CATALOG[name];
      histogram = meter.createHistogram(name, { unit, description, advice: { explicitBucketBoundaries: [...buckets] } });
      this.histograms.set(name, histogram);
    }
    histogram.record(value, definedAttributes(attributes));
  }

  set(name: MetricNameOf<'gauge'>, value: number, attributes?: MetricAttributes): void {
    const meter = this.meter();
    let gauge = this.gauges.get(name);
    if (gauge === undefined) {
      const { unit, description } = METRIC_CATALOG[name];
      gauge = meter.createGauge(name, { unit, description });
      this.gauges.set(name, gauge);
    }
    gauge.record(value, definedAttributes(attributes));
  }

  observe(name: MetricNameOf<'observable_gauge'>, observer: MetricObserver): MetricRegistration {
    const { unit, description } = METRIC_CATALOG[name];
    const gauge = this.meter().createObservableGauge(name, { unit, description });
    const callback = async (result: { observe(value: number, attributes?: Attributes): void }): Promise<void> => {
      for (const observation of await observer()) {
        result.observe(observation.value, definedAttributes(observation.attributes));
      }
    };
    gauge.addCallback(callback);
    return {
      stop: () => {
        gauge.removeCallback(callback);
      },
    };
  }
}

const instruments = new Instruments();

export function meter(): Instruments {
  return instruments;
}

export type { Instruments as Meter };

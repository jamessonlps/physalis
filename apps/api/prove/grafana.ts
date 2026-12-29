import { z } from 'zod';
import type { TraceSpan } from './trace-analysis.ts';

const Attribute = z.object({
  key: z.string(),
  value: z.looseObject({ stringValue: z.string().optional(), intValue: z.union([z.string(), z.number()]).optional(), boolValue: z.boolean().optional() }),
});

const RawSpan = z.object({
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().optional(),
  name: z.string(),
  kind: z.string().optional(),
  attributes: z.array(Attribute).default([]),
});

const TraceResponse = z.object({
  batches: z.array(
    z.object({
      scopeSpans: z.array(z.object({ scope: z.object({ name: z.string().optional() }).optional(), spans: z.array(RawSpan).default([]) })).default([]),
    }),
  ),
});

const LokiQuery = z.object({
  status: z.literal('success'),
  data: z.object({
    result: z.array(z.object({ stream: z.record(z.string(), z.string()), values: z.array(z.tuple([z.string(), z.string()]).rest(z.unknown())) })),
  }),
});

export interface LogLine {
  readonly line: string;
  readonly fields: Readonly<Record<string, string>>;
}

function hexOfBase64(id: string | undefined): string | undefined {
  return id === undefined || id === '' ? undefined : Buffer.from(id, 'base64').toString('hex');
}

function attributeText(value: z.infer<typeof Attribute>['value']): string | undefined {
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.intValue !== undefined) return String(value.intValue);
  return value.boolValue === undefined ? undefined : String(value.boolValue);
}

export class GrafanaClient {
  readonly #baseUrl: string;
  readonly #authorization: string;

  constructor(baseUrl: string, user: string, password: string) {
    this.#baseUrl = baseUrl;
    this.#authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  }

  #get(path: string): Promise<Response> {
    return fetch(`${this.#baseUrl}${path}`, {
      headers: { Authorization: this.#authorization, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
  }

  async isHealthy(): Promise<boolean> {
    return (await this.#get('/api/health')).ok;
  }

  async isReady(uid: 'tempo' | 'loki'): Promise<boolean> {
    return (await this.#get(`/api/datasources/proxy/uid/${uid}/ready`)).ok;
  }

  async fetchTrace(traceId: string): Promise<readonly TraceSpan[] | undefined> {
    const response = await this.#get(`/api/datasources/proxy/uid/tempo/api/traces/${traceId}`);
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`Tempo answered ${String(response.status)} when fetching the trace`);
    const parsed = TraceResponse.parse(await response.json());
    return parsed.batches.flatMap((batch) =>
      batch.scopeSpans.flatMap((scopeSpans) =>
        scopeSpans.spans.map((span) => ({
          traceId: hexOfBase64(span.traceId) ?? '',
          spanId: hexOfBase64(span.spanId) ?? '',
          parentSpanId: hexOfBase64(span.parentSpanId),
          name: span.name,
          kind: span.kind ?? 'SPAN_KIND_UNSPECIFIED',
          scope: scopeSpans.scope?.name ?? '',
          attributes: Object.fromEntries(
            span.attributes.flatMap(({ key, value }) => {
              const text = attributeText(value);
              return text === undefined ? [] : [[key, text] as const];
            }),
          ),
        })),
      ),
    );
  }

  async queryLogs(options: { serviceName: string; traceId: string; since: Date; until: Date }): Promise<readonly LogLine[]> {
    const query = `{service_name="${options.serviceName}"} | trace_id="${options.traceId}"`;
    const ns = (date: Date): string => String(BigInt(date.getTime()) * 1_000_000n);
    const params = new URLSearchParams({ query, start: ns(options.since), end: ns(options.until), limit: '50' });
    const response = await this.#get(`/api/datasources/proxy/uid/loki/loki/api/v1/query_range?${params.toString()}`);
    if (!response.ok) throw new Error(`Loki answered ${String(response.status)} to the log query`);
    const parsed = LokiQuery.parse(await response.json());
    return parsed.data.result.flatMap((stream) => stream.values.map(([, line]) => ({ line, fields: stream.stream })));
  }
}

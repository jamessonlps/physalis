export interface TraceSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  readonly name: string;
  readonly kind: string;
  readonly scope: string;
  readonly attributes: Readonly<Record<string, string>>;
}

export interface TraceVerdict {
  readonly hasHttp: boolean;
  readonly hasDomain: boolean;
  readonly hasSql: boolean;
  readonly chainOk: boolean;
}

const CREATE_TASK_PATH = /^\/workspaces\/[^/]+\/tasks$/;

function isCreateTaskRequest(span: TraceSpan): boolean {
  return (
    span.kind === 'SPAN_KIND_SERVER' &&
    span.attributes['http.request.method'] === 'POST' &&
    CREATE_TASK_PATH.test(span.attributes['url.path'] ?? '')
  );
}

function isTaskCreate(span: TraceSpan): boolean {
  return span.name === 'task.create';
}

function isPostgresQuery(span: TraceSpan): boolean {
  return span.attributes['db.system.name'] === 'postgresql';
}

function descendsFrom(span: TraceSpan, ancestor: TraceSpan, byId: ReadonlyMap<string, TraceSpan>): boolean {
  const seen = new Set<string>();
  let parentId = span.parentSpanId;
  while (parentId !== undefined && !seen.has(parentId)) {
    if (parentId === ancestor.spanId) return true;
    seen.add(parentId);
    parentId = byId.get(parentId)?.parentSpanId;
  }
  return false;
}

export function analyzeCreateTaskTrace(spans: readonly TraceSpan[], traceId: string): TraceVerdict {
  const inTrace = spans.filter((span) => span.traceId === traceId);
  const byId = new Map(inTrace.map((span) => [span.spanId, span]));
  const http = inTrace.filter(isCreateTaskRequest);
  const domain = inTrace.filter(isTaskCreate);
  const sql = inTrace.filter(isPostgresQuery);
  const chainOk = http.some((server) =>
    domain.some(
      (task) => descendsFrom(task, server, byId) && sql.some((query) => descendsFrom(query, task, byId)),
    ),
  );
  return { hasHttp: http.length > 0, hasDomain: domain.length > 0, hasSql: sql.length > 0, chainOk };
}

export function missingInTrace(verdict: TraceVerdict): string[] {
  const missing: string[] = [];
  if (!verdict.hasHttp) missing.push('the HTTP server span of the create-task POST');
  if (!verdict.hasDomain) missing.push('the task.create span');
  if (!verdict.hasSql) missing.push('a Postgres query span');
  if (!verdict.chainOk) missing.push('the HTTP > task.create > SQL chain (parent and child)');
  return missing;
}

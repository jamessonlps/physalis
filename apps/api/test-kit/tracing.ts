import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';

export function installTracing() {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
  trace.setGlobalTracerProvider(provider);
  return {
    spans: (): ReadableSpan[] => exporter.getFinishedSpans(),
    spansNamed: (name: string): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => span.name === name),
    reset: (): void => {
      exporter.reset();
    },
    exported: (span: ReadableSpan): string =>
      JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status }),
    dispose: async (): Promise<void> => {
      await provider.shutdown();
      trace.disable();
      context.disable();
      contextManager.disable();
    },
  };
}

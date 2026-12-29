import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';

export function createConnectionCounter() {
  const counted = new Set<string>();
  const keyOf = (socketId: string, documentName: string): string => `${socketId}\u0000${documentName}`;
  return {
    opened(socketId: string, documentName: string): void {
      counted.add(keyOf(socketId, documentName));
      meter().add(METRIC_NAMES.collabConnections, 1);
    },
    closed(socketId: string, documentName: string): void {
      if (counted.delete(keyOf(socketId, documentName))) meter().add(METRIC_NAMES.collabConnections, -1);
    },
  };
}

export function recordDocOperation(outcome: 'applied' | 'failed'): void {
  meter().add(METRIC_NAMES.collabDocOps, 1, { [METRIC_ATTRIBUTES.outcome]: outcome });
}

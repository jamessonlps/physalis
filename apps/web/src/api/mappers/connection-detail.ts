import type { AgentSession, Connection } from '@physalis/ui';

export interface ConnectionDetail {
  connection: Connection;
  periods: AgentSession[];
}

export function connectionDetailOf(connections: readonly Connection[], connectionId: string, periods: readonly AgentSession[]): ConnectionDetail | null {
  const connection = connections.find((item) => item.id === connectionId);
  if (connection === undefined) return null;
  const ordered = [...periods.filter((period) => period.state === 'open'), ...periods.filter((period) => period.state !== 'open')];
  return { connection, periods: ordered };
}

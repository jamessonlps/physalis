import type { BackupStateForOps } from '@physalis/core';
import { formatStatus } from '../status-format.ts';

export interface StatusPorts {
  readState(): Promise<BackupStateForOps>;
  print(text: string): void;
}

export async function runStatus(ports: StatusPorts): Promise<number> {
  ports.print(formatStatus(await ports.readState()));
  return 0;
}

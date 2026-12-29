import type { ExecutionContext } from '@physalis/contracts';
import { chainOfItem, type AgentCharge, type Transaction } from '../../../shared/persistence/index.ts';

export interface DocLifecycleWriter {
  readonly ctx: ExecutionContext;
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly agent?: AgentCharge;
}

export interface DocLifecycleDone<Response> {
  readonly response: Response;
  readonly archived: boolean;
}

export async function chargeDocLifecycle(tx: Transaction, writer: DocLifecycleWriter, docId: string): Promise<string | null> {
  const { agent } = writer;
  if (agent === undefined) return writer.sessionId;
  const chain = await chainOfItem(tx, writer.ctx, { id: docId, type: 'doc' });
  return agent.charge(() => Promise.resolve(chain));
}

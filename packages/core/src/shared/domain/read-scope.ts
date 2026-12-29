import type { AgentRoot } from '@physalis/contracts';

export interface ReadScope {
  readonly roots: readonly AgentRoot[];
  readonly hideLocalOnly: boolean;
}

export const WHOLE_WORKSPACE: readonly AgentRoot[] = [{ kind: 'workspace' }];

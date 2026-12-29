import type { FilterGroup } from '#lib/model/filters';

export type AiRun<T> =
  | { status: 'idle' }
  | { status: 'generating' }
  | {
      status: 'ready';
      result: T;
      basis: string[];
    }
  | { status: 'error'; message: string };

export const AI_IDLE: { status: 'idle' } = { status: 'idle' };

export interface TaskAi {
  description: AiRun<string>;
  subtasks: AiRun<string[]>;
  onGenerate: (kind: 'description' | 'subtasks') => void;
  onDiscard: (kind: 'description' | 'subtasks') => void;
}

export interface FilterAi {
  run: AiRun<FilterGroup>;
  phrase: string;
  onGenerate: (phrase: string) => void;
  onDiscard: () => void;
}

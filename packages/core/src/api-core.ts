import type { IdentityCoreApi, IdentityCoreBase } from './modules/identity/index.ts';
import type { HierarchyCoreApi, HierarchyCoreBase } from './modules/hierarchy/index.ts';
import type { TasksCoreApi, TasksCoreBase } from './modules/tasks/index.ts';
import type { TaskContentCoreApi, TaskContentCoreBase } from './modules/task-content/index.ts';
import type { RemindersCore, RemindersCoreBase } from './modules/reminders/index.ts';
import type { FilesCore } from './modules/files/index.ts';
import type { GithubCoreApi } from './modules/github/index.ts';
import type { AiCoreApi, AiCoreBase } from './modules/ai/index.ts';
import type { DocsCoreApi, DocsCoreBase } from './modules/docs/index.ts';
import type { BrainCore } from './modules/brain/index.ts';
import type { ChatCore } from './modules/chat/index.ts';
import type { BackupCore } from './modules/backup/index.ts';
import type { AgentsCoreApi, AgentsCoreBase } from './modules/agents/index.ts';
import type { SystemCore } from './shared/domain/index.ts';

export type * from './modules/identity/domain/results.ts';
export type * from './modules/hierarchy/domain/results.ts';
export type * from './modules/tasks/domain/results.ts';
export type * from './modules/task-content/domain/results.ts';
export type * from './modules/reminders/domain/results.ts';
export type * from './modules/files/domain/results.ts';
export type * from './modules/ai/domain/results.ts';
export type * from './modules/docs/domain/results.ts';
export type * from './modules/brain/domain/results.ts';
export type * from './modules/chat/domain/results.ts';
export type * from './modules/backup/domain/results.ts';
export type * from './modules/agents/domain/results.ts';
export type * from './modules/github/domain/results.ts';
export type { BackupOps, BackupOpsCore } from './modules/backup/index.ts';

export interface Core extends
  IdentityCoreBase,
  HierarchyCoreBase,
  TasksCoreBase,
  TaskContentCoreBase,
  RemindersCoreBase,
  AiCoreBase,
  DocsCoreBase,
  BrainCore,
  AgentsCoreBase {}

export interface ApiCore extends
  Core,
  IdentityCoreApi,
  HierarchyCoreApi,
  TasksCoreApi,
  TaskContentCoreApi,
  RemindersCore,
  FilesCore,
  AiCoreApi,
  DocsCoreApi,
  ChatCore,
  BackupCore,
  AgentsCoreApi,
  GithubCoreApi,
  SystemCore {}

import type { DashboardSpec } from './kit.ts';
import { apiHttp } from './dashboards/api-http.ts';
import { backup } from './dashboards/backup.ts';
import { database } from './dashboards/database.ts';
import { brainAi } from './dashboards/brain-ai.ts';
import { logs } from './dashboards/logs.ts';
import { mcp } from './dashboards/mcp.ts';
import { operations } from './dashboards/operations.ts';
import { runtime } from './dashboards/runtime.ts';
import { realtime } from './dashboards/realtime.ts';
import { overview } from './dashboards/overview.ts';
import { workerQueues } from './dashboards/worker-queues.ts';

export const DASHBOARDS: readonly DashboardSpec[] = [overview, apiHttp, brainAi, workerQueues, database, runtime, realtime, mcp, backup, operations, logs];

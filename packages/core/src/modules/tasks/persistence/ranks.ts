import { STATUS_GROUPS, TASK_PRIORITIES } from '@physalis/contracts';
import { statuses, tasks } from '@physalis/db';
import { sql } from 'drizzle-orm';

export const GROUP_RANK = sql<number>`(case ${statuses.group} ${sql.join(
  STATUS_GROUPS.map((group, index) => sql`when ${sql.raw(`'${group}'`)} then ${sql.raw(String(index))}`),
  sql` `,
)} end)`;

export const PRIORITY_RANK = sql<number>`(case ${tasks.priority} ${sql.join(
  TASK_PRIORITIES.map((priority, index) => sql`when ${sql.raw(`'${priority}'`)} then ${sql.raw(String(index))}`),
  sql` `,
)} else ${sql.raw(String(TASK_PRIORITIES.length))} end)`;

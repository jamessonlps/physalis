import { MY_WORK_GROUP_LIMIT, MyWorkOutput, type ExecutionContextInput, type WorkspaceId } from '@physalis/contracts';
import { items, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, between, eq, lt, ne, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { parseMyWorkRange } from '../domain/my-work.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { PRIORITY_RANK } from './ranks.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { enrichSummaries } from '../../../shared/persistence/index.ts';
import { countFrom, summaryFrom, visibleTask } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const Total = z.object({ total: z.int().min(0) });

async function readGroup(tx: Transaction, workspaceId: WorkspaceId, groupCondition: SQL, dueCondition: SQL) {
  const where = and(visibleTask(workspaceId), groupCondition, dueCondition);
  const [totalRow] = await countFrom(tx).where(where);
  const rows = await summaryFrom(tx)
    .where(where)
    .orderBy(asc(tasks.dueDate), asc(PRIORITY_RANK), asc(items.id))
    .limit(MY_WORK_GROUP_LIMIT);
  return { items: await enrichSummaries(tx, workspaceId, rows), total: Total.parse(totalRow).total };
}

export async function getMyWork(
  db: Database,
  context: ExecutionContextInput,
  today: string,
  weekStart: string,
): Promise<MyWorkOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.myWorkRead, spanAttributes(ctx, FEATURES.myWork), async () => {
    const range = parseMyWorkRange(today, weekStart);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const open = ne(statuses.group, 'closed');
      const closed = eq(statuses.group, 'closed');
      const inWeek = between(tasks.dueDate, range.weekStart, range.weekEnd);
      const overdue = await readGroup(tx, ctx.workspaceId, open, lt(tasks.dueDate, range.overdueBefore));
      const week = await readGroup(tx, ctx.workspaceId, open, inWeek);
      const done = await readGroup(tx, ctx.workspaceId, closed, inWeek);
      return MyWorkOutput.parse({ weekStart: range.weekStart, weekEnd: range.weekEnd, overdue, week, done });
    });
  });
}

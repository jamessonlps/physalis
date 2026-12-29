import {
  GetPlanToolInput,
  GetPlanToolOutput,
  ProposePlanToolInput,
  ProposePlanToolOutput,
  type McpPlan,
  type McpPlanOutcome,
  type PlanOutput,
} from '@physalis/contracts';
import { largestFitting } from '../budget.ts';
import { fitsLimit } from './collection.ts';
import { defineTool, needsScope, type ToolContext } from './define.ts';

const IDEMPOTENT = 'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

function outcomeOf(plan: PlanOutput): McpPlanOutcome | null {
  const { outcome } = plan;
  if (outcome?.kind !== 'conflict') return outcome;
  return { kind: 'conflict', tasks: outcome.tasks.map((task) => ({ ...task, ref: plan.labels.tasks[task.taskId]?.ref ?? null })) };
}

function toMcpPlan(plan: PlanOutput, count: number): McpPlan {
  const all = plan.operations.flatMap((operation) => {
    const label = plan.labels.tasks[operation.taskId];
    return label === undefined ? [] : [{ ref: label.ref, title: label.title }];
  });
  return {
    id: plan.id,
    title: plan.title,
    kind: plan.kind,
    state: plan.state,
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    decidedAt: plan.decidedAt,
    outcome: outcomeOf(plan),
    operationCount: plan.operations.length,
    tasks: all.slice(0, count),
    tasksOmitted: Math.max(0, all.length - count),
  };
}

function tasksThatFit(tool: ToolContext, plan: PlanOutput, render: (count: number) => Record<string, unknown>): number {
  const total = plan.operations.filter((operation) => plan.labels.tasks[operation.taskId] !== undefined).length;
  return largestFitting(Math.min(1, total), total, (n) => fitsLimit(tool, render(n)));
}

export const proposePlanTool = defineTool({
  name: 'propose_plan',
  title: 'Propose a plan',
  description:
    'Proposes a plan to move, archive or bulk-update several tasks at once; nothing is applied until the person approves it in "Approvals". ' +
    'The three kinds (kind): move (takes the tasks to the list toListId, and only it takes toListId), archive (archives the tasks, with no extra fields) and ' +
    'bulk_update (applies the same changes, in changes, to all the tasks: priority, type, dates, assignee, estimate, status, tags and fields; only it takes changes). ' +
    'Takes a title (title) and 1 to 100 tasks (taskIds: each one by its id or its ref, TASK-12, in any mix), with no repetition (the same task by id and by ref is a repetition). You do not send a revision or a status: the server reads the current task revisions and, when moving, ' +
    'uses the default status of the same group in the destination. It validates right away: the plan is valid for 15 minutes and then expires; only the person approves or rejects, and an approved plan is not undone with the work period. ' +
    'If a task changes after the proposal, the approval ends in a conflict and nothing is applied. ' +
    'To move or archive a single task, use this same plan with one task: update_task does not do that. ' +
    'The response is the stored plan, still pending: nothing was applied, the person decides in "Approvals", and get_plan reads the outcome (pending, applied, rejected, expired, conflict or failed). ' +
    'Possible refusals: not_found (a task or list that does not exist or is outside your reach), forbidden (no tasks:write permission, or a "Local only" space), ' +
    'and validation with the code duplicate_task, task_archived, same_list, status_mapping, tasks_in_different_lists, start_after_due or plan_no_effect (the plan would change nothing). ' +
    `${needsScope('tasks:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: ProposePlanToolInput,
  output: ProposePlanToolOutput,
  async run(tool, { plan: input, idempotencyKey }) {
    const { response, replayed } = await tool.core.proposePlan(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    const render = (count: number) => ({ plan: toMcpPlan(response, count), replayed, trace_id: traceId });
    return render(tasksThatFit(tool, response, render));
  },
});

export const getPlanTool = defineTool({
  name: 'get_plan',
  title: 'Read a plan',
  description:
    'Reads a plan you proposed, by id (planId, what propose_plan returned): the state (pending, applied, rejected, expired, conflict or failed), ' +
    'the dates, the tasks (ref and title) and the outcome. Applied: how many operations and tasks changed and the refs of the occurrences created. ' +
    'Conflict: the tasks that changed after the proposal, each with its ref, the expected revision and the current one (currentRevision null: the task no longer exists) and whether it is archived; nothing was applied, so read the tasks and propose a new plan. ' +
    'Failed: the error code, and nothing was applied. Rejected and expired: nothing was changed (after an expiry, propose a new plan). Pending: the person has not decided yet in "Approvals". ' +
    'It only reads your own plans and only those that reach tasks and lists inside the places of your connection: a plan from another agent, from another workspace, outside your reach or that does not exist is not_found. ' +
    'It cuts the task list at the size limit (tasksOmitted says how many were left out). Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: GetPlanToolInput,
  output: GetPlanToolOutput,
  async run(tool, { planId }) {
    const { core, ctx } = tool;
    const plan = await core.getPlan(ctx, planId, tool.now);
    const render = (count: number) => ({ plan: toMcpPlan(plan, count), trace_id: ctx.traceId });
    return render(tasksThatFit(tool, plan, render));
  },
});

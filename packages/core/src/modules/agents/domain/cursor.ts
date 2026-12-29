import { AgentSessionId, PlanId } from '@physalis/contracts';
import { z } from 'zod';
import { Microseconds } from '../../../shared/domain/cursor-microseconds.ts';

export const PlanCursorKey = z.strictObject({ c: Microseconds, id: PlanId });
export type PlanCursorKey = z.infer<typeof PlanCursorKey>;

export const WorkPeriodCursorKey = z.strictObject({ c: Microseconds, id: AgentSessionId });
export type WorkPeriodCursorKey = z.infer<typeof WorkPeriodCursorKey>;

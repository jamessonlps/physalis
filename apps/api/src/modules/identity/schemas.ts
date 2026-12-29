import {
  LoginInput,
  MeResponse,
  WorkspaceSummary,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const LoginInputSchema = LoginInput.extend({}).openapi('LoginInput');
export const WorkspaceSummarySchema = WorkspaceSummary.extend({}).openapi('WorkspaceSummary');
export const MeResponseSchema = MeResponse.extend({ workspaces: z.array(WorkspaceSummarySchema) }).openapi('MeResponse');

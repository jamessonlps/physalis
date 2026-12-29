import { ErrorResponse } from '@physalis/contracts';
import '@hono/zod-openapi';

export const ErrorResponseSchema = ErrorResponse.extend({}).openapi('ErrorResponse');

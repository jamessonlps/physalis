import {
  HealthReadyResponse,
  HealthResponse,
} from '@physalis/contracts';

export const HealthResponseSchema = HealthResponse.extend({}).openapi('HealthResponse');
export const HealthReadyResponseSchema = HealthReadyResponse.extend({}).openapi('HealthReadyResponse');

import { ApproveOauthRequestResponse, DenyOauthRequestResponse, OauthRequestView, type ApproveOauthRequestInput } from '@physalis/contracts';
import type { AuthorizeAppInput } from '@physalis/ui';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { toApiPlace } from './connections';

export function fetchOauthRequest(client: ApiClient, workspaceId: string, requestId: string, signal?: AbortSignal): Promise<OauthRequestView> {
  return client.read({ path: workspacePath(workspaceId, 'oauth', 'requests', requestId), schema: OauthRequestView, ...withSignal(signal) });
}

export function approveOauthRequestBody(input: AuthorizeAppInput): ApproveOauthRequestInput {
  return { name: input.name, scopes: [...input.scopes], places: input.places.map(toApiPlace) };
}

export function approveOauthRequest(client: ApiClient, workspaceId: string, requestId: string, input: AuthorizeAppInput): Promise<ApproveOauthRequestResponse> {
  return client.write({
    method: 'POST',
    path: workspacePath(workspaceId, 'oauth', 'requests', requestId, 'approve'),
    body: approveOauthRequestBody(input),
    schema: ApproveOauthRequestResponse,
  });
}

export function denyOauthRequest(client: ApiClient, workspaceId: string, requestId: string): Promise<DenyOauthRequestResponse> {
  return client.write({ method: 'POST', path: workspacePath(workspaceId, 'oauth', 'requests', requestId, 'deny'), schema: DenyOauthRequestResponse });
}

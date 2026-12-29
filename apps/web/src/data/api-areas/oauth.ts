import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import type { AuthorizeAppInput } from '@physalis/ui';
import { useMemo } from 'react';

import { isApiError } from '../../api/core/errors';
import { keysAffectedByAgentWrite } from '../../api/query-keys/index';
import { fetchOauthRequest } from '../../api/endpoints/oauth';
import { toAuthorizeAppRequest } from '../../api/mappers/oauth';
import { oauthKeys } from '../../api/query-keys/oauth';
import { approveOauthAuthorization, denyOauthAuthorization } from '../../api/workflows/oauth-authorize';
import type { DataHooks, OauthDecisionActions } from '../hook-types';
import { api } from '../source';
import { PENDING, useActiveWorkspaceId, useInvalidate } from './shared';

function useOauthRequest(requestId: string | undefined): ReturnType<DataHooks['useOauthRequest']> {
  const workspaceId = useActiveWorkspaceId();
  const found = useQuery({
    queryKey: oauthKeys.request(workspaceId ?? '', requestId ?? ''),
    queryFn: workspaceId === null || requestId === undefined ? skipToken : ({ signal }) => fetchOauthRequest(api, workspaceId, requestId, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    meta: { routeOnError: 'unauthenticated-only' },
  });
  const request = useMemo(() => (found.data === undefined ? undefined : toAuthorizeAppRequest(found.data)), [found.data]);
  if (request !== undefined) return { status: 'success', data: request, error: null };
  if (found.isError) return isApiError(found.error) && found.error.kind === 'not-found' ? { status: 'success', data: null, error: null } : { status: 'error', data: undefined, error: found.error };
  return PENDING;
}

function useOauthDecision(requestId: string | undefined): OauthDecisionActions {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByAgentWrite);
  const { mutateAsync: approve } = useMutation({
    mutationFn: async (input: AuthorizeAppInput) =>
      workspaceId === null || requestId === undefined ? ({ kind: 'expired' } as const) : approveOauthAuthorization(api, workspaceId, requestId, input),
    onSettled: invalidate,
  });
  const { mutateAsync: deny } = useMutation({
    mutationFn: async () => (workspaceId === null || requestId === undefined ? ({ kind: 'expired' } as const) : denyOauthAuthorization(api, workspaceId, requestId)),
  });
  return useMemo(() => ({ approve, deny: () => deny() }), [approve, deny]);
}

export const oauthHooks: Pick<DataHooks, 'useOauthRequest' | 'useOauthDecision'> = { useOauthRequest, useOauthDecision };

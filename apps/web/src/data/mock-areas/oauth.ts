import type { AuthorizeAppInput, AuthorizeAppRequest } from '@physalis/ui';
import { useMemo } from 'react';

import type { DataHooks, OauthDecisionActions, QueryResult } from '../hook-types';
import { createToken } from './engine/store';
import { settle, success } from './shared';

const SIMULATED_REQUEST: AuthorizeAppRequest = { client: { name: 'Claude Code', redirectHost: '127.0.0.1', local: true }, requestedScopes: [] };

function useOauthRequest(requestId: string | undefined): QueryResult<AuthorizeAppRequest | null> {
  return success(requestId === undefined ? null : SIMULATED_REQUEST);
}

function useOauthDecision(): OauthDecisionActions {
  return useMemo(
    () => ({
      approve: (input: AuthorizeAppInput) =>
        settle(() => {
          createToken({ ...input, expiresInDays: null });
          return { kind: 'done', decision: 'approved' } as const;
        }),
      deny: () => settle(() => ({ kind: 'done', decision: 'denied' }) as const),
    }),
    [],
  );
}

export const oauthHooks: Pick<DataHooks, 'useOauthRequest' | 'useOauthDecision'> = { useOauthRequest, useOauthDecision };

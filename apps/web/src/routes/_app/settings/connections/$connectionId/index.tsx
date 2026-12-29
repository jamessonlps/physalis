import { m } from '@physalis/i18n';
import { ConnectionScreen, toast, type ConnectionScreenState } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { connectionDetailOf } from '../../../../../api/mappers/connection-detail';
import { connectionRefusalText } from '../../../../../api/presenters/connections';
import { useAppMutations, useClock, useConnections, useHierarchy, useRetry, useSessions } from '../../../../../data/hooks';

export const Route = createFileRoute('/_app/settings/connections/$connectionId/')({ component: ConnectionRoute });

function traceNote(traceId: string | null): string {
  return traceId === null ? '' : ` ${m.common.traceId({ traceId })}`;
}

function ConnectionRoute() {
  const { connectionId } = Route.useParams();
  const connections = useConnections();
  const periods = useSessions(connectionId);
  const spaces = useHierarchy();
  const { now } = useClock();
  const mutations = useAppMutations();
  const retry = useRetry();
  const [revoking, setRevoking] = useState(false);

  const detail = connections.data ? connectionDetailOf(connections.data, connectionId, periods.data?.periods ?? []) : null;
  const state: ConnectionScreenState =
    connections.status === 'pending' ? 'loading' : connections.status === 'error' ? 'error' : detail === null ? 'not-found' : 'ready';

  return (
    <ConnectionScreen
      state={state}
      connection={detail?.connection ?? null}
      periods={detail?.periods ?? []}
      periodsState={periods.status === 'pending' ? 'loading' : periods.status === 'error' ? 'error' : 'ready'}
      hasMorePeriods={periods.data?.more.hasMore ?? false}
      loadingMorePeriods={periods.data?.more.loading ?? false}
      loadMorePeriodsError={periods.data?.more.failed ?? false}
      {...(periods.data ? { onLoadMorePeriods: periods.data.more.load } : {})}
      spaces={spaces.data ?? []}
      now={now}
      revoking={revoking}
      onRetry={retry}
      onUpdate={async (edit) => {
        const result = await mutations.updateConnection(connectionId, edit);
        if (result.ok) {
          toast(m.connections.savedTitle, { description: m.connections.savedDescription({ name: edit.name }) });
          return null;
        }
        if (result.reason === 'failed') return `${m.common.nothingChangedTryAgain}${traceNote(result.traceId)}`;
        if (result.reason === 'not-found') return m.connections.gone;
        return connectionRefusalText(result.reason);
      }}
      onRevoke={() => {
        const connection = detail?.connection;
        setRevoking(true);
        void mutations.revokeConnection(connectionId).then((result) => {
          setRevoking(false);
          if (result.ok || result.reason === 'not-found') {
            toast(m.connections.revokedTitle, {
              description: connection ? m.connections.revokedDoneDescription({ agent: connection.agent.name, name: connection.name }) : undefined,
            });
            return;
          }
          toast.error(m.connections.revokeFailedTitle, { description: `${m.connections.revokeFailedDescription}${traceNote(result.traceId)}` });
        });
      }}
    />
  );
}

import { m } from '@physalis/i18n';
import { WorkPeriodScreen, type WorkPeriodScreenState } from '@physalis/ui';
import { createFileRoute, Navigate, useNavigate } from '@tanstack/react-router';

import { periodRedirect } from '../../../../../../api/mappers/connection-routes';
import { useSessionUndo } from '../../../../../../containers/use-session-actions';
import { useClock, useConnections, useRetry, useSessionConnectionId, useSessionDetail } from '../../../../../../data/hooks';

export const Route = createFileRoute('/_app/settings/connections/$connectionId/periods/$periodId')({ component: WorkPeriodRoute });

function WorkPeriodRoute() {
  const { connectionId, periodId } = Route.useParams();
  const detail = useSessionDetail(periodId);
  const connections = useConnections();
  const { now } = useClock();
  const navigate = useNavigate();
  const retry = useRetry();
  const owner = useSessionConnectionId(periodId);
  const data = detail.data ?? null;
  const undo = useSessionUndo(periodId);
  const more = data?.moreChanges;
  const state: WorkPeriodScreenState = detail.status === 'pending' ? 'loading' : detail.status === 'error' ? 'error' : data ? 'ready' : 'not-found';
  const connection = connections.data?.find((item) => item.id === connectionId);

  if (owner.status === 'success') {
    const redirect = periodRedirect(connectionId, periodId, owner.data);
    if (redirect !== null) return <Navigate {...redirect} replace />;
  }

  return (
    <WorkPeriodScreen
      state={state}
      connection={{ id: connectionId, name: connection?.name ?? m.connections.connection }}
      period={data?.session ?? null}
      changes={data?.changes ?? []}
      now={now}
      undone={data?.undone ?? false}
      {...(data?.undoAvailable === undefined ? {} : { undoAvailable: data.undoAvailable })}
      {...(data?.totals === undefined ? {} : { totals: data.totals })}
      {...(more ? { hasMoreChanges: more.hasMore, loadingMoreChanges: more.loading, onLoadMoreChanges: more.load } : {})}
      undoOpen={undo.open}
      undoState={undo.state}
      undoItems={data?.undoItems ?? []}
      onRetry={retry}
      onRetryUndo={undo.retry}
      onUndoOpenChange={undo.onOpenChange}
      onConfirmUndo={undo.confirm}
      onOpenTask={(ref) => {
        void navigate({ to: '.', search: (prev) => ({ ...prev, task: ref }) });
      }}
    />
  );
}

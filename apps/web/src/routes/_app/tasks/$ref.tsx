import { NotFoundScreen } from '@physalis/ui';
import { createFileRoute, Navigate } from '@tanstack/react-router';

import { useTask } from '../../../data/hooks';

export const Route = createFileRoute('/_app/tasks/$ref')({ component: TaskLinkRoute });

function TaskLinkRoute() {
  const { ref } = Route.useParams();
  const normalized = ref.trim().toUpperCase();
  const task = useTask(normalized);

  if (task.status === 'pending') return null;
  if (task.status === 'success' && task.data) {
    return <Navigate to="/lists/$listId/board" params={{ listId: task.data.listId }} search={{ task: normalized }} replace />;
  }
  return <NotFoundScreen missingRef={normalized} />;
}

import { AppStateScreen } from '@physalis/ui';
import { createFileRoute, Outlet } from '@tanstack/react-router';

import { AppLayout } from '../containers/app-layout';
import { requireSession } from '../data/session';

export const Route = createFileRoute('/_app')({
  beforeLoad: ({ context, location }) => requireSession(context.queryClient, location),
  pendingComponent: () => <AppStateScreen kind="initial-loading" />,
  component: AppRoute,
});

function AppRoute() {
  return (
    <AppLayout>
      <Outlet />
    </AppLayout>
  );
}

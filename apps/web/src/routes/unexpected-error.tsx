import { m } from '@physalis/i18n';
import { createFileRoute } from '@tanstack/react-router';

import { requireInScope } from '../data/source';

export const Route = createFileRoute('/unexpected-error')({
  beforeLoad: ({ location }) => {
    requireInScope(location.pathname);
  },
  component: CrashRoute,
});

function CrashRoute(): never {
  throw new Error(m.shell.simulatedCrash);
}

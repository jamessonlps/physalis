import { m } from '@physalis/i18n';
import { AppStateScreen, toast } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';

import { useAuth } from '../data/hooks';

export const Route = createFileRoute('/sign-out')({ component: SignOutRoute });

function SignOutRoute() {
  const auth = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    void auth.signOut().then((result) => {
      if (!active) return;
      if (result === 'ok') {
        toast(m.auth.signedOut);
        void navigate({ to: '/sign-in', replace: true });
        return;
      }
      toast.error(m.auth.signOutFailed, { description: m.auth.signOutNoResponse });
      void navigate({ to: '/', replace: true });
    });
    return () => {
      active = false;
    };
  }, [auth, navigate]);

  return <AppStateScreen kind="initial-loading" />;
}

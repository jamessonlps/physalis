import { AppStateScreen } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { safeReturnPath } from '../../api/core/routing';
import { useServerCheck } from '../../data/hooks';

interface ServerDownSearch {
  from?: string;
}

export const Route = createFileRoute('/state/server-unavailable')({
  validateSearch: (search: Record<string, unknown>): ServerDownSearch => {
    const back = safeReturnPath(search['from']);
    return back === null ? {} : { from: back };
  },
  component: ServerDownRoute,
});

const RETRY_EVERY_SECONDS = 15;

function ServerDownRoute() {
  const navigate = useNavigate();
  const checkServer = useServerCheck();
  const { from } = Route.useSearch();
  const [seconds, setSeconds] = useState(RETRY_EVERY_SECONDS);
  const checking = useRef(false);

  const retry = useCallback(() => {
    if (checking.current) return;
    checking.current = true;
    setSeconds(RETRY_EVERY_SECONDS);
    void checkServer().then((up) => {
      checking.current = false;
      if (up) void navigate({ to: from ?? '/', replace: true });
    });
  }, [checkServer, navigate, from]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (seconds <= 1) retry();
      else setSeconds(seconds - 1);
    }, 1000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [seconds, retry]);

  return <AppStateScreen kind="server-unavailable" nextRetryInSeconds={seconds} onRetry={retry} />;
}

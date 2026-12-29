import { m } from '@physalis/i18n';
import { ConnectionsScreen, toast, type CreatedConnection } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { mcpServerUrl } from '../../../../api/presenters/mcp-address';
import { connectionRefusalText } from '../../../../api/presenters/connections';
import { screenStateOf, useAppMutations, useClock, useConnections, useHierarchy, useRetry } from '../../../../data/hooks';

export const Route = createFileRoute('/_app/settings/connections/')({ component: ConnectionsRoute });

function copy(text: string, message: string) {
  void navigator.clipboard.writeText(text).then(
    () => {
      toast(message);
    },
    () => {
      toast.error(m.common.copyFailedTitle, { description: m.common.copyFailedDescription });
    },
  );
}

function traceNote(traceId: string | null): string {
  return traceId === null ? '' : ` ${m.common.traceId({ traceId })}`;
}

function ConnectionsRoute() {
  const serverUrl = mcpServerUrl(window.location.origin);
  const connections = useConnections();
  const spaces = useHierarchy();
  const { now } = useClock();
  const mutations = useAppMutations();
  const retry = useRetry();
  const [created, setCreated] = useState<CreatedConnection | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  return (
    <ConnectionsScreen
      state={screenStateOf(connections)}
      connections={connections.data ?? []}
      spaces={spaces.data ?? []}
      now={now}
      serverUrl={serverUrl}
      createdConnection={created}
      creating={creating}
      createError={createError}
      onRetry={retry}
      onCreate={(input) => {
        setCreating(true);
        setCreateError(null);
        void mutations.createConnection(input).then((result) => {
          setCreating(false);
          if (result.ok) {
            setCreated({ connection: result.token, secret: result.secret });
            return;
          }
          if (result.reason === 'secret-lost') {
            toast.error(m.connections.secretLostTitle, {
              description: m.connections.secretLostDescription({ name: result.token.name }),
            });
            return;
          }
          if (result.reason === 'failed') {
            setCreateError(`${m.common.nothingChangedTryAgain}${traceNote(result.traceId)}`);
            return;
          }
          setCreateError(connectionRefusalText(result.reason === 'not-found' ? 'place-missing' : result.reason));
        });
      }}
      onCloseCreate={() => {
        setCreated(null);
        setCreateError(null);
      }}
      onCopy={(text, what) => {
        copy(text, what === 'token' ? m.connections.tokenCopied : what === 'config' ? m.connections.configCopied : m.connections.commandCopied);
      }}
    />
  );
}

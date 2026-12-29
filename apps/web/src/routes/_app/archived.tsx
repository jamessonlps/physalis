import { m } from '@physalis/i18n';
import { ArchivedScreen, toast, type ArchivedTab } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { undoRestoreItems } from '../../api/mappers/archive';
import { announceArchiveFailure, announceRestoreDocFailure, announceRestoreFailure } from '../../containers/organize-feedback';
import { screenStateOf, useArchived, useArchivedDocs, useDocActions, useOrganizeMutations, useRetry } from '../../data/hooks';

export const Route = createFileRoute('/_app/archived')({ component: ArchivedRoute });

function ArchivedRoute() {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<ArchivedTab>('tasks');
  const archived = useArchived(query);
  const archivedDocs = useArchivedDocs(query);
  const mutations = useOrganizeMutations();
  const docActions = useDocActions();
  const retry = useRetry();
  const [restoringRef, setRestoringRef] = useState<string | null>(null);
  const [restoringDocRef, setRestoringDocRef] = useState<string | null>(null);
  const items = archived.data?.items ?? [];
  const more = archived.data?.more;
  const docItems = archivedDocs.data?.items ?? [];
  const docsMore = archivedDocs.data?.more;

  return (
    <ArchivedScreen
      state={screenStateOf(archived)}
      items={items}
      total={archived.data?.total ?? 0}
      query={query}
      onQueryChange={setQuery}
      restoringRef={restoringRef}
      onRestore={(ref) => {
        const item = items.find((entry) => entry.located.task.ref === ref);
        if (!item) return;
        const id = item.located.task.id;
        setRestoringRef(ref);
        void mutations.restore([id]).then((result) => {
          setRestoringRef(null);
          if (!result.ok) {
            announceRestoreFailure(ref, result);
            return;
          }
          const withSubtasks = result.restored.length - 1;
          toast.success(m.trash.taskRestored({ ref }), {
            description: m.trash.restoredTo({ location: item.located.location, subtasks: withSubtasks }),
            action: {
              label: m.common.undo,
              onClick: () => {
                void mutations.archive(undoRestoreItems([id], result.restored)).then((undone) => {
                  if (undone.ok) toast(m.trash.restoreUndone, { description: ref });
                  else announceArchiveFailure(ref, undone);
                });
              },
            },
          });
        });
      }}
      onRetry={retry}
      tab={tab}
      onTabChange={setTab}
      docs={{
        state: screenStateOf(archivedDocs),
        items: docItems,
        total: archivedDocs.data?.total ?? 0,
        restoringRef: restoringDocRef,
        onRetry: retry,
        onRestore: (ref) => {
          const item = docItems.find((entry) => entry.id === ref);
          if (!item) return;
          setRestoringDocRef(ref);
          void docActions.restore(ref).then((result) => {
            setRestoringDocRef(null);
            if (!result.ok) {
              announceRestoreDocFailure(ref, result);
              return;
            }
            const location = item.location.map((segment) => segment.name).join(' › ');
            toast.success(m.trash.docRestored({ ref }), { ...(location === '' ? {} : { description: m.trash.restoredTo({ location, subtasks: 0 }) }) });
          });
        },
        ...(docsMore ? { hasMore: docsMore.hasMore, loadingMore: docsMore.loading, loadMoreError: docsMore.failed, onLoadMore: docsMore.load } : {}),
      }}
      {...(more ? { hasMore: more.hasMore, loadingMore: more.loading, loadMoreError: more.failed, onLoadMore: more.load } : {})}
    />
  );
}

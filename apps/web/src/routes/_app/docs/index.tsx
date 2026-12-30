import { DocsScreen, type HierarchyTarget } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useMemo, useState } from 'react';

import { useDocWrites } from '../../../containers/use-doc-navigation';
import { screenStateOf, useClock, useDocs, useHierarchy, useRetry } from '../../../data/hooks';
import { normalize } from '../../../data/normalize-text';

interface DocsSearch {
  location?: string;
}

const KINDS = ['space', 'folder', 'list'] as const;

function parseLocation(value: string | undefined): HierarchyTarget | null {
  if (value === undefined) return null;
  const [kind, id] = value.split(':');
  const found = KINDS.find((item) => item === kind);
  return found && id ? { kind: found, id } : null;
}

export const Route = createFileRoute('/_app/docs/')({
  validateSearch: (search: Record<string, unknown>): DocsSearch => {
    const location = search['location'];
    return typeof location === 'string' && parseLocation(location) !== null ? { location } : {};
  },
  component: DocsRoute,
});

function DocsRoute() {
  const { location: locationParam } = Route.useSearch();
  const location = useMemo(() => parseLocation(locationParam), [locationParam]);
  const docs = useDocs(location);
  const writes = useDocWrites();
  const retry = useRetry();
  const { now } = useClock();
  const spaces = useHierarchy().data ?? [];
  const firstSpace = spaces[0];
  const target: HierarchyTarget | null = location ?? (firstSpace ? { kind: 'space', id: firstSpace.id } : null);
  const [query, setQuery] = useState('');
  const all = docs.data?.docs ?? [];
  const terms = normalize(query).split(/\s+/).filter((term) => term !== '');
  const shown = all.filter((doc) => {
    const haystack = normalize(`${doc.title} ${doc.excerpt}`);
    return terms.every((term) => haystack.includes(term));
  });

  return (
    <DocsScreen
      state={screenStateOf(docs)}
      location={docs.data?.location ?? []}
      spaces={spaces}
      docs={shown}
      total={all.length}
      query={query}
      onQueryChange={setQuery}
      now={now}
      importsAvailable
      {...(target === null
        ? {}
        : {
            onCreateDoc: () => {
              writes.createIn(target);
            },
          })}
      onRetry={retry}
    />
  );
}

import { m } from '@physalis/i18n';
import { ObsidianImportScreen, toast } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';

import { partialRetryTitle } from '../../../api/presenters/imports';
import { screenStateOf, useImportActions, useObsidianImport, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/imports/obsidian')({ component: ObsidianImportRoute });

function ObsidianImportRoute() {
  const job = useObsidianImport();
  const actions = useImportActions();
  const retry = useRetry();

  return (
    <ObsidianImportScreen
      state={screenStateOf(job)}
      job={job.data ?? null}
      onRetryNote={(id) => {
        const note = job.data?.notes.find((item) => item.id === id);
        void actions.retryNote(id).then((outcome) => {
          if (outcome === 'ok') toast.success(m.imports.noteImported, note ? { description: note.title } : {});
          else toast.error(m.imports.noteNotImportedTitle, { description: m.imports.stillSameReason });
        });
      }}
      onRetryFailed={() => {
        void actions.retryFailed().then(({ imported, failed }) => {
          if (failed === 0) toast.success(imported === 1 ? m.imports.noteImported : m.imports.notesImported({ count: imported }));
          else if (imported === 0) toast.error(m.imports.noneImported, { description: m.imports.sameReasonEachFailure });
          else toast(partialRetryTitle(imported, failed), { description: m.imports.seeFailures });
        });
      }}
      onRetry={retry}
    />
  );
}

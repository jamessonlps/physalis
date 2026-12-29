import type { ObsidianImport } from '@physalis/ui';
import { useMemo } from 'react';

import * as workspace from './engine/workspace';
import type { ImportActions, QueryResult, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

export function buildImportActions(): ImportActions {
  return {
    retryNote: (noteId) => settle(() => workspace.retryImportNote(noteId)),
    retryFailed: () => settle(() => workspace.retryFailedNotes()),
  };
}

function useObsidianImport(): QueryResult<ObsidianImport | null> {
  const state = useAppState();
  const pending = useSimulatedPending('obsidian-import', state.simulation.slow);
  if (state.simulation.listError) return failure("The import didn't load.");
  return pending ? PENDING : success(state.obsidianImport);
}

function useImportActions(): ImportActions {
  return useMemo(buildImportActions, []);
}

export const importHooks: Pick<DataHooks, 'useObsidianImport' | 'useImportActions'> = { useObsidianImport, useImportActions };

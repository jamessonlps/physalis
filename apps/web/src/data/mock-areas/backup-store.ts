import type { BackupDestinationInput, BackupOverview } from '@physalis/ui';

import {
  finishSimulatedValidation,
  initialBackup,
  requestSimulatedValidation,
  saveSimulatedDestination,
  SIMULATED_VALIDATION_MS,
} from './backup-sim';

let state: BackupOverview = initialBackup(new Date());
const listeners = new Set<() => void>();
let timer: number | null = null;
let createdFolders: readonly string[] = [];

export function getCreatedFolders(): readonly string[] {
  return createdFolders;
}

export function getBackupState(): BackupOverview {
  return state;
}

export function subscribeBackup(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setState(next: BackupOverview) {
  state = next;
  for (const listener of listeners) listener();
}

function scheduleValidation() {
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = null;
    setState(finishSimulatedValidation(state, new Date()));
  }, SIMULATED_VALIDATION_MS);
}

export function saveBackupDestination(input: BackupDestinationInput): { field: 'secretAccessKey'; code: 'required' } | null {
  const saved = saveSimulatedDestination(state, input, new Date());
  if (!saved.ok) return { field: saved.field, code: saved.code };
  if (input.kind === 'folder' && input.path !== '') createdFolders = [...createdFolders, input.path];
  setState(saved.overview);
  scheduleValidation();
  return null;
}

export function requestBackupValidation() {
  setState(requestSimulatedValidation(state, new Date()));
  scheduleValidation();
}

export function resetBackup() {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  createdFolders = [];
  setState(initialBackup(new Date()));
}

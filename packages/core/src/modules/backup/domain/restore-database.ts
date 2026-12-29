import { validation } from '@physalis/contracts';
import { DomainFailure } from '../../../shared/domain/index.ts';

export const RESTORE_DATABASE_PREFIX = 'physalis_restore_';

export const RESTORE_DATABASE_PATTERN = /^physalis_restore_[a-z0-9]{8,16}$/;

export const RESERVED_DATABASES: readonly string[] = ['postgres', 'template0', 'template1'];

export const OPERATOR_SESSION_MAX_TTL_MINUTES = 15;

export type RestoreDatabaseRefusal = 'restore_database_is_main' | 'restore_database_reserved' | 'restore_database_name_invalid';

export function restoreDatabaseRefusal(name: string, mainDatabase: string): RestoreDatabaseRefusal | null {
  if (name === mainDatabase) return 'restore_database_is_main';
  if (RESERVED_DATABASES.includes(name)) return 'restore_database_reserved';
  if (!RESTORE_DATABASE_PATTERN.test(name)) return 'restore_database_name_invalid';
  return null;
}

export function assertRestoreDatabaseName(name: string, mainDatabase: string): string {
  const refusal = restoreDatabaseRefusal(name, mainDatabase);
  if (refusal !== null) throw new DomainFailure(validation([{ path: ['database'], code: refusal }]));
  return name;
}

export type RecreatableDatabaseRefusal = 'recreate_database_name_invalid';

export function recreatableDatabaseRefusal(name: string): RecreatableDatabaseRefusal | null {
  if (name === '' || RESERVED_DATABASES.includes(name)) return 'recreate_database_name_invalid';
  return null;
}

export function assertRecreatableDatabaseName(name: string): string {
  const refusal = recreatableDatabaseRefusal(name);
  if (refusal !== null) throw new DomainFailure(validation([{ path: ['database'], code: refusal }]));
  return name;
}

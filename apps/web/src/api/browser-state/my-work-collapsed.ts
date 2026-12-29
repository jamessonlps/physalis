export const MY_WORK_COLLAPSED_KEY_PREFIX = 'physalis:my-work:';

export const MY_WORK_COLLAPSED_DEFAULT: ReadonlySet<string> = new Set(['done']);

export type MyWorkStorage = Pick<Storage, 'getItem' | 'setItem'>;

export type MyWorkStorageSource = () => MyWorkStorage;

export const browserMyWorkStorage: MyWorkStorageSource = () => window.localStorage;

const keyOf = (workspaceId: string): string => `${MY_WORK_COLLAPSED_KEY_PREFIX}${workspaceId}`;

export function readMyWorkCollapsed(storage: MyWorkStorageSource, workspaceId: string): ReadonlySet<string> {
  try {
    const stored = storage().getItem(keyOf(workspaceId));
    if (stored === null) return MY_WORK_COLLAPSED_DEFAULT;
    const parsed: unknown = JSON.parse(stored);
    if (!Array.isArray(parsed) || !parsed.every((entry): entry is string => typeof entry === 'string')) return MY_WORK_COLLAPSED_DEFAULT;
    return new Set(parsed);
  } catch {
    return MY_WORK_COLLAPSED_DEFAULT;
  }
}

export function writeMyWorkCollapsed(storage: MyWorkStorageSource, workspaceId: string, collapsed: ReadonlySet<string>): boolean {
  try {
    storage().setItem(keyOf(workspaceId), JSON.stringify([...collapsed]));
    return true;
  } catch {
    return false;
  }
}

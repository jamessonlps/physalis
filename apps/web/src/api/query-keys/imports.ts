import { queryKeys } from './index';

export const importKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'imports'] as const,
  latest: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'imports', 'latest'] as const,
};

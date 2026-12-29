export function workspacePath(workspaceId: string, ...segments: string[]): string {
  return ['', 'workspaces', ...[workspaceId, ...segments].map((segment) => encodeURIComponent(segment))].join('/');
}

export function withSignal(signal: AbortSignal | undefined): { signal: AbortSignal } | Record<string, never> {
  return signal === undefined ? {} : { signal };
}

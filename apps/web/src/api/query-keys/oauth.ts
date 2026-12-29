export const oauthKeys = {
  request: (workspaceId: string, requestId: string) => ['workspace', workspaceId, 'oauth-request', requestId] as const,
};

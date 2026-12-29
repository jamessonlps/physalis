import { m } from '@physalis/i18n';

export type ConnectionClient = 'claude-code' | 'codex' | 'gemini-cli' | 'openbot' | 'other';

export const CONNECTION_CLIENTS: readonly ConnectionClient[] = ['claude-code', 'codex', 'gemini-cli', 'openbot', 'other'];

export interface ClientStep {
  text: string;
  value?: string;
}

export interface ClientSnippet {
  client: ConnectionClient;
  label: string;
  kind: 'command' | 'config' | 'steps';
  where: string;
  text: string;
  steps: ClientStep[];
}

function command(client: ConnectionClient, label: string, where: string, text: string): ClientSnippet {
  return { client, label, kind: 'command', where, text, steps: [] };
}

function config(client: ConnectionClient, label: string, where: string, text: string): ClientSnippet {
  return { client, label, kind: 'config', where, text, steps: [] };
}

export function connectionClientSnippets(endpoint: string, token: string): Record<ConnectionClient, ClientSnippet> {
  const header = `Bearer ${token}`;
  const openbot: ClientStep[] = [
    { text: m.connections.openbotOpen },
    { text: m.connections.openbotTransport },
    { text: m.connections.openbotUrl, value: endpoint },
    { text: m.connections.openbotHeader, value: header },
    { text: m.connections.openbotFolder },
    { text: m.connections.openbotTest },
  ];
  return {
    'claude-code': command(
      'claude-code',
      'Claude Code',
      m.connections.terminalWhere,
      `claude mcp add --scope user --transport http physalis ${endpoint} --header "Authorization: ${header}"`,
    ),
    codex: config('codex', 'Codex', m.connections.codexWhere, `[mcp_servers.physalis]\nurl = "${endpoint}"\nhttp_headers = { Authorization = "${header}" }`),
    'gemini-cli': command(
      'gemini-cli',
      'Gemini CLI',
      m.connections.terminalWhere,
      `gemini mcp add --scope user --transport http physalis ${endpoint} --header "Authorization: ${header}"`,
    ),
    openbot: {
      client: 'openbot',
      label: 'OpenBot',
      kind: 'steps',
      where: m.connections.openbotWhere,
      text: openbot.map((step, index) => `${String(index + 1)}. ${step.text}${step.value === undefined ? '' : ` ${step.value}`}`).join('\n'),
      steps: openbot,
    },
    other: config(
      'other',
      m.connections.otherClient,
      m.connections.otherWhere,
      JSON.stringify({ mcpServers: { physalis: { url: endpoint, headers: { Authorization: header } } } }, null, 2),
    ),
  };
}

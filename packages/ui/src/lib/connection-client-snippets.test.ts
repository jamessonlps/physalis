import { describe, expect, it } from 'vitest';

import { CONNECTION_CLIENTS, connectionClientSnippets } from '#lib/connection-client-snippets';

const ENDPOINT = 'http://127.0.0.1:8787/mcp';
const TOKEN = 'psp_example_00000000000000000000000000000000000';

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

describe('[ui:connection-client-snippets] what to paste in each client', () => {
  const snippets = connectionClientSnippets(ENDPOINT, TOKEN);

  it('[ui:connection-client-snippets] there are five, in the order of the tabs', () => {
    expect(CONNECTION_CLIENTS).toEqual(['claude-code', 'codex', 'gemini-cli', 'openbot', 'other']);
    expect(CONNECTION_CLIENTS.map((client) => snippets[client].label)).toEqual(['Claude Code', 'Codex', 'Gemini CLI', 'OpenBot', 'Other client']);
    expect(CONNECTION_CLIENTS.every((client) => snippets[client].client === client)).toBe(true);
  });

  it('[ui:connection-client-snippets] the two terminal clients get a command with the address, --scope user and the header', () => {
    expect(snippets['claude-code'].kind).toBe('command');
    expect(snippets['claude-code'].text).toBe(`claude mcp add --scope user --transport http physalis ${ENDPOINT} --header "Authorization: Bearer ${TOKEN}"`);
    expect(snippets['gemini-cli'].kind).toBe('command');
    expect(snippets['gemini-cli'].text).toBe(`gemini mcp add --scope user --transport http physalis ${ENDPOINT} --header "Authorization: Bearer ${TOKEN}"`);
  });

  it('[ui:connection-client-snippets] Codex gets the block of config.toml', () => {
    expect(snippets.codex.kind).toBe('config');
    expect(snippets.codex.text).toBe(`[mcp_servers.physalis]\nurl = "${ENDPOINT}"\nhttp_headers = { Authorization = "Bearer ${TOKEN}" }`);
  });

  it('[ui:connection-client-snippets] "Other client" gets the mcpServers format, valid JSON', () => {
    expect(snippets.other.kind).toBe('config');
    expect(JSON.parse(snippets.other.text)).toEqual({ mcpServers: { physalis: { url: ENDPOINT, headers: { Authorization: `Bearer ${TOKEN}` } } } });
  });

  it('[ui:connection-client-snippets] OpenBot gets the steps of its screen, with the address and the header to copy', () => {
    const steps = snippets.openbot.steps;
    expect(snippets.openbot.kind).toBe('steps');
    expect(steps.map((step) => step.text)).toEqual([
      'Open Your settings › Connectors and MCP servers › MCP server.',
      'Under Transport, choose URL (HTTP).',
      'Under Server URL, paste the address:',
      'Under Headers, add Authorization with the value:',
      'Leave Working folder empty.',
      'Click Test connection.',
    ]);
    expect(steps.filter((step) => step.value !== undefined).map((step) => step.value)).toEqual([ENDPOINT, `Bearer ${TOKEN}`]);
    expect(snippets.openbot.text.split('\n')).toHaveLength(6);
  });

  it('[ui:connection-client-snippets] the token is in the command of every client exactly once and never in a label or a sentence', () => {
    for (const client of CONNECTION_CLIENTS) {
      const snippet = snippets[client];
      expect(occurrences(snippet.text, TOKEN)).toBe(1);
      expect(snippet.label).not.toContain(TOKEN);
      expect(snippet.where).not.toContain(TOKEN);
      expect(snippet.steps.filter((step) => step.text.includes(TOKEN))).toEqual([]);
    }
  });

  it('[ui:connection-client-snippets] another token changes only the token', () => {
    const other = connectionClientSnippets(ENDPOINT, 'psp_other');
    for (const client of CONNECTION_CLIENTS) {
      expect(other[client].text).toBe(snippets[client].text.replace(TOKEN, 'psp_other'));
      expect(other[client].text).not.toContain(TOKEN);
    }
  });
});

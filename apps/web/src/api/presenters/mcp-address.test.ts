import { it, expect, describe } from 'vitest';

import { mcpServerUrl } from './mcp-address';

describe('MCP server address', () => {
  it('[web-api:mcp-address] comes from the page origin, with /mcp, whatever the port or the path the person is on', () => {
    expect(mcpServerUrl('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173/mcp');
    expect(mcpServerUrl('http://localhost:4173')).toBe('http://localhost:4173/mcp');
    expect(mcpServerUrl('https://physalis.local')).toBe('https://physalis.local/mcp');
    expect(mcpServerUrl('http://127.0.0.1:5173/settings/connections?x=1')).toBe('http://127.0.0.1:5173/mcp');
    expect(mcpServerUrl('http://127.0.0.1:5173/')).toBe('http://127.0.0.1:5173/mcp');
  });
});

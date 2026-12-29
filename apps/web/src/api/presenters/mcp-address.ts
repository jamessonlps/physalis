export function mcpServerUrl(origin: string): string {
  return new URL('/mcp', origin).href;
}

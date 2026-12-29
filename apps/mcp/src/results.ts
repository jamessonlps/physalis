import type { ErrorBody, ErrorResponse } from '@physalis/contracts';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

function wellFormed(value: unknown): unknown {
  if (typeof value === 'string') return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (value !== null && typeof value === 'object') return wellFormedRecord(Object.entries(value));
  return value;
}

function wellFormedRecord(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined).map(([key, value]) => [key.toWellFormed(), wellFormed(value)]));
}

function resultOf(structured: Record<string, unknown>, isError: boolean): CallToolResult {
  const normalized = wellFormedRecord(Object.entries(structured));
  const text = JSON.stringify(normalized);
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text }], structuredContent: normalized };
}

export function successResult(structured: Record<string, unknown>): CallToolResult {
  return resultOf(structured, false);
}

export function errorResult(error: ErrorBody): CallToolResult {
  const structured: ErrorResponse = { error };
  return resultOf(structured, true);
}

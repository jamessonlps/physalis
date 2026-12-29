import type { ErrorBody } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { errorResult, successResult } from './results.ts';

const TRACE_ID = 'a'.repeat(32);
const LONE = '\uD800';

describe('[mcp:text-equals-structured] the tool result', () => {
  it('[mcp:text-equals-structured] success: one text block with the compact JSON of structuredContent, keys in the order the object was built', () => {
    const structured = { z: 1, a: 'ok', nested: { list: [1, 'two', null, true, { deep: 'x' }] }, nothing: null, trace_id: TRACE_ID };
    const result = successResult(structured);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(structured);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(structured) }]);
    expect(result.content).toEqual([{ type: 'text', text: '{"z":1,"a":"ok","nested":{"list":[1,"two",null,true,{"deep":"x"}]},"nothing":null,"trace_id":"' + TRACE_ID + '"}' }]);
  });

  it('[mcp:text-equals-structured] error: isError, structuredContent { error } and one text block with its compact JSON', () => {
    const error: ErrorBody = { code: 'not_found', message: 'Not found.', details: { resource: 'task' }, traceId: TRACE_ID };
    const result = errorResult(error);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({ error });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ error }) }]);
  });

  it('[mcp:text-equals-structured] a lone surrogate, at any depth and in a key, goes out as U+FFFD in both channels, and the two stay equal', () => {
    const structured = { title: `a${LONE}b`, items: [{ name: LONE }, [`x${LONE}`]], [`k${LONE}`]: 'v', trace_id: TRACE_ID };
    const result = successResult(structured);
    const expected = { title: 'a�b', items: [{ name: '�' }, ['x�']], 'k�': 'v', trace_id: TRACE_ID };
    expect(result.structuredContent).toEqual(expected);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(expected) }]);
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
    expect(text).toBe(JSON.stringify(result.structuredContent));
    expect(text.isWellFormed()).toBe(true);
    expect(text).not.toContain('\\ud800');

    const failed = errorResult({ code: 'validation', message: `m${LONE}`, traceId: TRACE_ID });
    expect(failed.structuredContent).toEqual({ error: { code: 'validation', message: 'm�', traceId: TRACE_ID } });
    expect(failed.content).toEqual([{ type: 'text', text: JSON.stringify(failed.structuredContent) }]);
  });

  it('[mcp:text-equals-structured] a key with an undefined value, at the top and nested, leaves both channels, which stay equal', () => {
    const structured = { a: 1, gone: undefined, nested: { kept: 'x', gone: undefined, list: [{ gone: undefined, b: 2 }] }, trace_id: TRACE_ID };
    const result = successResult(structured);
    const expected = { a: 1, nested: { kept: 'x', list: [{ b: 2 }] }, trace_id: TRACE_ID };
    expect(result.structuredContent).toStrictEqual(expected);
    expect(Object.keys(result.structuredContent ?? {})).toEqual(['a', 'nested', 'trace_id']);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(structured) }]);
  });
});

import { describe, expect, it } from 'vitest';
import { headersGetter } from './trace-context.ts';

describe('reading the traceparent headers', () => {
  const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
  const headers = new Headers({ TraceParent: traceparent, tracestate: 'a=b' });

  it('reads the header by name, case-insensitively, and returns undefined if it does not exist', () => {
    expect(headersGetter.get(headers, 'traceparent')).toBe(traceparent);
    expect(headersGetter.get(headers, 'baggage')).toBeUndefined();
  });

  it('lists the names of the headers present', () => {
    expect([...headersGetter.keys(headers)].sort()).toEqual(['traceparent', 'tracestate']);
  });
});

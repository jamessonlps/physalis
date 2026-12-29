import { it, expect, describe } from 'vitest';
import { STATUS_ERROR_CODES } from '@physalis/contracts';
import { QueryClient } from '@tanstack/react-query';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { deleteListStatus, reorderListStatus, createListStatus, replaceListStatuses } from '../endpoints/statuses';
import { queryKeys } from '../query-keys/index';
import { keysAffectedByStatusWrite, statusKeys } from '../query-keys/statuses';
import { statusErrorCode, isStatusOrderConflict, statusErrorMessage, STATUS_ERROR_MESSAGES, STATUS_ORDER_CONFLICT_MESSAGE } from './statuses';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-000000000201';
const STATUS = '00000000-0000-4000-8000-000000000301';
const TARGET = '00000000-0000-4000-8000-000000000302';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const error = (status: number, code: string, details: unknown) => json(status, { error: { code, message: 'x', traceId: '4bf92f3577b34da6a3ce929d0e0e4736', details } });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (caught) {
    return caught;
  }
  throw new Error('the promise did not fail');
}

describe('[web-api:status-adapter] list status client', () => {

  it('[web-api:status-adapter] the status validation code and the order conflict are recognized; other errors are not', async () => {
    const { api } = recordingClient(
      error(422, 'validation', { issues: [{ path: ['targetStatusId'], code: 'destination_required' }] }),
      error(409, 'conflict', { reason: 'order' }),
      error(422, 'validation', { issues: [{ path: ['body', 'name'], code: 'too_big' }] }),
      error(409, 'conflict', { reason: 'idempotency' }),
    );

    const required = await rejectionOf(deleteListStatus(api, WS, LIST, STATUS, null));
    const order = await rejectionOf(reorderListStatus(api, WS, LIST, STATUS, { beforeStatusId: TARGET, afterStatusId: null }));
    const tooBig = await rejectionOf(createListStatus(api, WS, LIST, { name: 'a', color: 'gray', group: 'active' }));
    const idempotency = await rejectionOf(replaceListStatuses(api, WS, LIST, { kind: 'template', templateId: 'video' }));

    expect(required).toBeInstanceOf(ApiError);
    expect([statusErrorCode(required), statusErrorCode(order), statusErrorCode(tooBig), statusErrorCode(new Error('x'))]).toEqual(['destination_required', null, null, null]);
    expect([isStatusOrderConflict(order), isStatusOrderConflict(idempotency), isStatusOrderConflict(required), isStatusOrderConflict(null)]).toEqual([true, false, false, false]);
  });
});

const validation = (code: string) => new ApiError({ kind: 'validation', status: 422, traceId: null, issues: [{ path: [], code }] });

describe('[web-api:status-errors] the sentence for each error of the status writes', () => {
  it('[web-api:status-errors] each validation code becomes the right sentence, and no code is left without one', () => {
    expect(statusErrorMessage(validation('name_taken'))).toBe('A status with this name already exists.');
    expect(statusErrorMessage(validation('last_in_group'))).toBe('Every list needs at least one status in Not started and one in Closed.');
    expect(statusErrorMessage(validation('destination_required'))).toBe("Choose where this status's tasks go.");
    expect(statusErrorMessage(validation('status_mapping'))).toBe('A group with tasks would be left with no status. Include at least one status in each group that has tasks.');
    expect(statusErrorMessage(validation('status_limit'))).toBe('The list reached the limit of 30 statuses.');
    expect(statusErrorMessage(validation('same_list'))).toBe("Choose another list: you can't copy a list's own statuses.");
    expect(statusErrorMessage(validation('destination_is_source'))).toBe("The destination can't be the status being deleted.");
    expect(statusErrorMessage(validation('status_outside_list'))).toBe('The destination must be a status of this list.');
    expect(statusErrorMessage(validation('unknown_template'))).toBe('That template no longer exists.');
    expect(statusErrorMessage(validation('empty_changes'))).toBe("There's nothing to change.");
    for (const code of Object.values(STATUS_ERROR_CODES)) {
      expect(statusErrorMessage(validation(code)), code).toBe(STATUS_ERROR_MESSAGES[code]);
      expect(STATUS_ERROR_MESSAGES[code], code).not.toBe('');
    }
    expect(Object.keys(STATUS_ERROR_MESSAGES).sort()).toEqual(Object.values(STATUS_ERROR_CODES).sort());
  });

  it('[web-api:status-errors] the order conflict asks for a re-read, and the item that disappeared has its own sentence', () => {
    expect(statusErrorMessage(new ApiError({ kind: 'conflict', status: 409, traceId: null, reason: 'order' }))).toBe('The order changed in another tab; we reloaded the list.');
    expect(STATUS_ORDER_CONFLICT_MESSAGE).toBe('The order changed in another tab; we reloaded the list.');
    expect(statusErrorMessage(new ApiError({ kind: 'not-found', status: 404, traceId: null, resource: 'status' }))).toBe('The status or the list no longer exists; we reloaded the list.');
    expect(statusErrorMessage(new ApiError({ kind: 'conflict', status: 409, traceId: null, reason: 'idempotency' }))).toBe("Couldn't save the change. Try again.");
  });

  it('[web-api:status-errors] any other failure takes the general sentence, with the trace when the API gave it', () => {
    const general = "Couldn't save the change. Try again.";
    expect(statusErrorMessage(new ApiError({ kind: 'unavailable', status: 503, traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }))).toBe(`${general} Trace ID: 4bf92f3577b34da6a3ce929d0e0e4736.`);
    expect(statusErrorMessage(new ApiError({ kind: 'forbidden', status: 403, traceId: null }))).toBe(general);
    expect(statusErrorMessage(new Error('network'))).toBe(general);
    expect(statusErrorMessage(validation('too_big'))).toBe(general);
  });
});

describe('[web-api:status-invalidates] what a status write re-reads', () => {
  const OTHER_WS = '11111111-1111-4111-8111-111111111111';
  const keys = {
    hierarchy: queryKeys.hierarchy(WS),
    statuses: statusKeys.list(WS, LIST),
    page: queryKeys.listTasks(WS, LIST, { sort: 'manual' }),
    task: queryKeys.task(WS, 'TASK-1'),
    myWork: queryKeys.myWork(WS, '2026-11-21', '2026-11-15'),
    search: queryKeys.search(WS, { q: 'script' }),
    otherStatuses: statusKeys.list(OTHER_WS, LIST),
    me: queryKeys.me,
  };

  function seeded() {
    const client = new QueryClient();
    for (const key of Object.values(keys)) client.setQueryData(key, { data: JSON.stringify(key) });
    return client;
  }

  it('[web-api:status-invalidates] the write the API refuses also re-reads: whoever asked sees the state the server has', async () => {
    const client = seeded();
    const { api } = recordingClient(error(409, 'conflict', { reason: 'order' }));
    const refused = await rejectionOf(reorderListStatus(api, WS, LIST, STATUS, { beforeStatusId: TARGET, afterStatusId: null }));
    expect(isStatusOrderConflict(refused)).toBe(true);
    await Promise.all(keysAffectedByStatusWrite(WS).map((queryKey) => client.invalidateQueries({ queryKey })));
    expect(client.getQueryState(keys.statuses)?.isInvalidated).toBe(true);
  });
});

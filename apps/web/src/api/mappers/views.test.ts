import { it, expect, describe } from 'vitest';
import { View } from '@physalis/contracts';

import { toListViewOptions, toViewOptions, toSavedView, toWriteResult, toCreateResult } from './views';

const VIEW_A = '00000000-0000-4000-8000-000000000a01';
const VIEW_B = '00000000-0000-4000-8000-000000000a02';
const TAG = '00000000-0000-4000-8000-000000000b01';
const DROPDOWN = '00000000-0000-4000-8000-000000000c01';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const optionsJson = (patch: Record<string, unknown> = {}) => ({
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
  ...patch,
});
const row = (id: string, name: string, patch: Record<string, unknown> = {}) =>
  View.parse({ id, kind: 'list', name, builtIn: false, options: optionsJson(), revision: 3, ...patch });

describe('[web-api:views] the views client, the option conversion and the keys', () => {

  it('[web-api:views] the option conversion goes and comes back: the version stays out of the screen and the advanced filter goes and comes back', () => {
    const view = row(VIEW_A, 'Full', {
      options: optionsJson({ sort: 'priority', groupBy: `field:${DROPDOWN}`, columns: ['type', `field:${DROPDOWN}`], priorities: ['high', 'none'], types: ['bug'], showClosed: false, tagIds: [TAG], cardFieldIds: [DROPDOWN], query: 'abc' }),
    });

    const forScreen = toListViewOptions(view.options);

    expect(forScreen).toEqual({
      sort: 'priority',
      groupBy: `field:${DROPDOWN}`,
      columns: ['type', `field:${DROPDOWN}`],
      priorities: ['high', 'none'],
      types: ['bug'],
      showClosed: false,
      tagIds: [TAG],
      cardFieldIds: [DROPDOWN],
      query: 'abc',
      filter: null,
    });
    expect(toViewOptions(forScreen)).toEqual({ version: 1, ...forScreen });
    expect(forScreen.columns).not.toBe(view.options.columns);
    expect(toViewOptions(forScreen).tagIds).not.toBe(forScreen.tagIds);
    expect(toSavedView(view)).toEqual({ id: VIEW_A, name: 'Full', kind: 'list', builtIn: false, options: forScreen });
  });
});

describe('[web-api:views-write] the plan of each action and the result', () => {

  it('[web-api:views-write] the result becomes what the screen receives: without the created view, only ok; creating without a view or with a conflict is a failure', () => {
    const created = toSavedView(row(VIEW_B, 'By type'));

    expect(toWriteResult({ ok: true, created })).toEqual({ ok: true });
    expect(toWriteResult({ ok: false, reason: 'conflict' })).toEqual({ ok: false, reason: 'conflict' });
    expect(toWriteResult({ ok: false, reason: 'not-found' })).toEqual({ ok: false, reason: 'not-found' });
    expect(toCreateResult({ ok: true, created })).toEqual({ ok: true, view: created });
    expect(toCreateResult({ ok: true, created: null })).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(toCreateResult({ ok: false, reason: 'conflict' })).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(toCreateResult({ ok: false, reason: 'failed', traceId: TRACE })).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
  });
});

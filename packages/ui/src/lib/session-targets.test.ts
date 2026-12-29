import { describe, expect, it } from 'vitest';

import type { SessionTargetPath } from '#lib/domain';

import { addTarget, coveredByAny } from './session-targets';

const personal: SessionTargetPath = { target: { kind: 'space', id: 'sp-personal' }, path: [{ id: 'sp-personal', name: 'Personal', kind: 'space' }] };
const juniper: SessionTargetPath = { target: { kind: 'space', id: 'sp-juniper' }, path: [{ id: 'sp-juniper', name: 'Juniper', kind: 'space' }] };
const home: SessionTargetPath = {
  target: { kind: 'folder', id: 'f-home' },
  path: [
    { id: 'sp-personal', name: 'Personal', kind: 'space' },
    { id: 'f-home', name: 'Home', kind: 'folder' },
  ],
};
const reads: SessionTargetPath = {
  target: { kind: 'list', id: 'l-readings' },
  path: [
    { id: 'sp-studies', name: 'Studies', kind: 'space' },
    { id: 'l-readings', name: 'Readings', kind: 'list' },
  ],
};
const workspace: SessionTargetPath = { target: { kind: 'workspace' }, path: [] };

describe('[ui:session-roots-texts] the places of a connection', () => {
  it('[ui:session-roots-texts] adding a destination: one already covered changes nothing, a wider one takes the place of what it covers', () => {
    expect(coveredByAny([personal], home.path)).toBe(true);
    expect(coveredByAny([home], personal.path)).toBe(false);
    expect(coveredByAny([workspace], reads.path)).toBe(true);
    expect(addTarget([personal], home)).toEqual([personal]);
    expect(addTarget([home, juniper], personal)).toEqual([juniper, personal]);
    expect(addTarget([home, reads], workspace)).toEqual([workspace]);
    expect(addTarget([juniper], reads)).toEqual([juniper, reads]);
  });
});

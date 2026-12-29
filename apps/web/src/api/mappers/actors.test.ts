import { it, expect, describe } from 'vitest';

import { toActor, actorDirectory, unknownActor } from './actors';

const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';
const ANA = '00000000-0000-4000-8000-0000000000f3';

describe('workspace actors', () => {

  it('user becomes person and agent becomes agent; only your own actor gets the "You" mark', () => {
    expect(toActor({ id: ME, kind: 'user', name: 'John Doe' }, ME)).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(toActor({ id: ANA, kind: 'user', name: 'Ana' }, ME)).toEqual({ id: ANA, name: 'Ana', kind: 'human' });
    expect(toActor({ id: CODEX, kind: 'agent', name: 'Codex' }, null)).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
  });

  it('the directory keeps the API order and finds each actor by id; whoever is not in it appears as unknown, without an invented name', () => {
    const directory = actorDirectory(
      [
        { id: ME, kind: 'user', name: 'John Doe' },
        { id: CODEX, kind: 'agent', name: 'Codex' },
      ],
      ME,
    );

    expect(directory.all.map((actor) => actor.id)).toEqual([ME, CODEX]);
    expect(directory.get(CODEX)).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(directory.get(ANA)).toEqual(unknownActor(ANA));
    expect(unknownActor(ANA)).toEqual({ id: ANA, name: 'Unknown actor', kind: 'human' });
  });
});

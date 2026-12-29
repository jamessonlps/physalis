import { ErrorResponse, forbidden, ListActorsOutput } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, OTHER_WORKSPACE_ID, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const ACTORS_URL = `/workspaces/${WORKSPACE_ID}/actors`;
const ACTORS = {
  items: [
    { id: ACTOR_ID, kind: 'user', name: 'Dev' },
    { id: '019a0000-0000-7000-8000-000000001010', kind: 'user', name: 'Maria' },
    { id: '019a0000-0000-7000-8000-000000001003', kind: 'agent', name: 'Claude Code' },
    { id: '019a0000-0000-7000-8000-000000001004', kind: 'agent', name: 'Importer' },
  ],
};

function setup(overrides: Partial<ApiCore> = {}) {
  const listActors = vi.fn<ApiCore['listActors']>(() => Promise.resolve(ListActorsOutput.parse(ACTORS)));
  return { ...createTestApp({ core: { listActors, ...overrides } }), listActors };
}

describe('[api:actors-route] GET /workspaces/{workspaceId}/actors', () => {
  it('[api:actors-route] returns { items } with id, type and name of each actor, in the order the core delivers them (people, then agents)', async () => {
    const { app } = setup();

    const response = await app.request(ACTORS_URL, { headers: BEARER });

    expect(response.status).toBe(200);
    const body = ListActorsOutput.parse(await response.json());
    expect(body).toEqual(ACTORS);
    expect(body.items.map((actor) => `${actor.kind}:${actor.name}`)).toEqual(['user:Dev', 'user:Maria', 'agent:Claude Code', 'agent:Importer']);
  });

  it('[api:actors-route] the core receives the route’s workspace context, with the session person’s actor and the request trace', async () => {
    const { app, listActors } = setup();

    const response = await app.request(ACTORS_URL, { headers: BEARER });

    expect(listActors).toHaveBeenCalledExactlyOnceWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
  });

  it('[api:actors-route] a workspace the person is not a member of returns 404 not_found, the same as a nonexistent one, and the core lists nothing', async () => {
    const { app, listActors } = setup();

    const response = await app.request(`/workspaces/${OTHER_WORKSPACE_ID}/actors`, { headers: BEARER });

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'not_found', details: { resource: 'workspace' } });
    expect(listActors).not.toHaveBeenCalled();
  });

  it('[api:actors-route] without a session returns 401, and the core lists nothing', async () => {
    const { app, listActors } = setup();

    const response = await app.request(ACTORS_URL);

    expect(response.status).toBe(401);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('unauthenticated');
    expect(listActors).not.toHaveBeenCalled();
  });

  it('[api:actors-route] a workspace id that is not a UUID returns 422 at path.workspaceId', async () => {
    const { app, listActors } = setup();

    const response = await app.request('/workspaces/not-a-uuid/actors', { headers: BEARER });

    expect(response.status).toBe(422);
    expect(ErrorResponse.parse(await response.json()).error.details?.issues?.[0]?.path).toEqual(['path', 'workspaceId']);
    expect(listActors).not.toHaveBeenCalled();
  });

  it('[api:actors-route] a domain refusal from the core comes out in the single format: forbidden becomes 403', async () => {
    const { app } = setup({ listActors: () => Promise.reject(new DomainFailure(forbidden())) });

    const response = await app.request(ACTORS_URL, { headers: BEARER });

    expect(response.status).toBe(403);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('forbidden');
  });
});

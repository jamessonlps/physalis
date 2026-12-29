import { DEFAULT_BRAIN_ABILITIES, ErrorResponse, forbidden, ListAiProvidersOutput, SetBrainAbilityResponse, conflict } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { BEARER, createTestApp, emptyAiConfig, MCP_TOKEN_TEXT, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const URL = `/workspaces/${WORKSPACE_ID}/ai/brain-abilities`;
const put = (app: ReturnType<typeof createTestApp>['app'], body: unknown, headers: Record<string, string> = { ...BEARER, 'Content-Type': 'application/json', 'Idempotency-Key': 'key-1' }) =>
  app.request(URL, { method: 'PUT', headers, body: JSON.stringify(body) });
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;
const OFF = SetBrainAbilityResponse.parse({ brainAbilities: { ...DEFAULT_BRAIN_ABILITIES, structure: false } });

describe('[api:brain-abilities-routes] the route that turns a group on or off', () => {
  it('[api:brain-abilities-routes] answers the five groups, passes the body and the key to the core and marks the repeat', async () => {
    const setBrainAbility = vi
      .fn<ApiCore['setBrainAbility']>()
      .mockResolvedValueOnce({ response: OFF, replayed: false })
      .mockResolvedValueOnce({ response: OFF, replayed: true });
    const { app } = createTestApp({ core: { setBrainAbility } });
    const first = await put(app, { group: 'structure', enabled: false });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(OFF);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(setBrainAbility.mock.calls[0]?.slice(1)).toEqual([{ group: 'structure', enabled: false }, 'key-1']);
    expect((await put(app, { group: 'structure', enabled: false })).headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:brain-abilities-routes] 401 without a session and with the MCP token, 422 without the key or with an unknown group, 403 for an agent, 409 for a reused key', async () => {
    const setBrainAbility = vi
      .fn<ApiCore['setBrainAbility']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')));
    const { app } = createTestApp({ core: { setBrainAbility } });
    const json = { 'Content-Type': 'application/json' };
    expect((await put(app, { group: 'structure', enabled: false }, { ...json, Origin: ORIGIN, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await put(app, { group: 'structure', enabled: false }, { ...json, Authorization: `Bearer ${MCP_TOKEN_TEXT}`, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await put(app, { group: 'structure', enabled: false }, { ...json, ...BEARER })).status).toBe(422);
    for (const body of [{ group: 'move_tasks', enabled: false }, { group: 'structure' }, { group: 'structure', enabled: 'no' }, { group: 'structure', enabled: false, extra: 1 }]) {
      const refused = await put(app, body);
      expect(refused.status).toBe(422);
      expect((await errorOf(refused)).code).toBe('validation');
    }
    expect(setBrainAbility).not.toHaveBeenCalled();
    expect((await put(app, { group: 'edit_docs', enabled: true })).status).toBe(403);
    expect((await put(app, { group: 'edit_docs', enabled: true })).status).toBe(409);
  });

  it('[api:brain-abilities-routes] GET .../ai/providers carries the groups from the configuration: all on without a row, and the stored ones', async () => {
    const usage = () => Promise.resolve({ day: '2026-11-30', resetsAt: '2026-12-01T03:00:00.000Z', budgets: [] });
    const providers = (app: ReturnType<typeof createTestApp>['app']) => app.request(`/workspaces/${WORKSPACE_ID}/ai/providers`, { headers: BEARER });
    const empty = createTestApp({ core: { getAiUsage: usage } });
    const all = ListAiProvidersOutput.parse(await (await providers(empty.app)).json());
    expect(all.brainAbilities).toEqual({ editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true });
    const stored = { ...DEFAULT_BRAIN_ABILITIES, editDocs: false, structure: false };
    const configured = createTestApp({ core: { getAiUsage: usage, loadAiConfig: (context) => Promise.resolve({ ...emptyAiConfig(context.workspaceId), brainAbilities: stored }) } });
    expect(ListAiProvidersOutput.parse(await (await providers(configured.app)).json()).brainAbilities).toEqual(stored);
  });
});

import { it, expect, describe } from 'vitest';
import { DEFAULT_BRAIN_ABILITIES, ListAiProvidersOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { aiProvidersViewOf, brainAbilityItemsOf } from '../mappers/ai';
import { aiSettingsFailureOf, aiSettingsFailureText, brainAbilitySettled, brainAbilityStarted, NO_BRAIN_ABILITY_ROWS } from '../presenters/ai';
import { keysAffectedByAiSettingsWrite, queryKeys } from '../query-keys/index';
import { setBrainAbility } from './ai';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

function recordingClient(...replies: Response[]) {
  const calls: { method: string; url: string; body: unknown; key: string | null }[] = [];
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

describe('[web-api:brain-abilities-client] what the Brain can do in "Settings > AI"', () => {
  it('[web-api:brain-abilities-client] turns a group off with PUT and Idempotency-Key and returns the five groups', async () => {
    const after = { brainAbilities: { ...DEFAULT_BRAIN_ABILITIES, structure: false } };
    const { api, calls } = recordingClient(json(200, after));
    expect(await setBrainAbility(api, WS, { group: 'structure', enabled: false })).toEqual(after);
    expect(calls).toEqual([{ method: 'PUT', url: `/api/workspaces/${WS}/ai/brain-abilities`, body: { group: 'structure', enabled: false }, key: 'key-1' }]);
  });

  it('[web-api:brain-abilities-client] the groups reach the screen in its order, from the providers read', () => {
    const abilities = { editTasks: true, attachFiles: false, editDocs: true, archiveDocs: false, structure: true };
    expect(brainAbilityItemsOf(abilities)).toEqual([
      { group: 'edit_tasks', enabled: true },
      { group: 'attach_files', enabled: false },
      { group: 'edit_docs', enabled: true },
      { group: 'archive_docs', enabled: false },
      { group: 'structure', enabled: true },
    ]);
    const output = ListAiProvidersOutput.parse({
      providers: [],
      mode: 'auto',
      secretsKey: 'configured',
      appModels: { cloud: { ref: null, source: null }, local: { ref: null, source: null } },
      brainAbilities: abilities,
    });
    expect(aiProvidersViewOf(output).brainAbilities).toEqual(brainAbilityItemsOf(abilities));
  });

  it('[web-api:brain-abilities-client] the failure sentence names what was not saved, and the PUT re-reads the providers and the chat catalog', () => {
    expect(aiSettingsFailureText({ reason: 'failed', traceId: TRACE }, 'brain-ability')).toBe(`Couldn't save what Brain can do. Nothing was changed. Try again. Trace ID: ${TRACE}`);
    expect(aiSettingsFailureText(aiSettingsFailureOf(new Error('network')), 'brain-ability')).toBe("Couldn't save what Brain can do. Nothing was changed. Try again.");
    expect(keysAffectedByAiSettingsWrite(WS)).toEqual([queryKeys.aiProviders(WS), queryKeys.chatProviders(WS)]);
  });

  it('[web-api:brain-abilities-client] the state of each row: the group saving loses its old error, the others keep theirs; a refusal puts the sentence on its row', () => {
    const failed = brainAbilitySettled(brainAbilityStarted(NO_BRAIN_ABILITY_ROWS, 'edit_docs'), 'edit_docs', { ok: false, reason: 'failed', traceId: null });
    expect(failed).toEqual({ saving: null, errors: { edit_docs: "Couldn't save what Brain can do. Nothing was changed. Try again." } });
    const other = brainAbilitySettled(brainAbilityStarted(failed, 'structure'), 'structure', { ok: false, reason: 'not-found' });
    expect(Object.keys(other.errors)).toEqual(['edit_docs', 'structure']);
    const saving = brainAbilityStarted(other, 'edit_docs');
    expect(saving).toEqual({ saving: 'edit_docs', errors: { structure: other.errors.structure } });
    expect(brainAbilitySettled(saving, 'edit_docs', { ok: true })).toEqual({ saving: null, errors: { structure: other.errors.structure } });
  });
});

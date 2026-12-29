import { DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX, TASK_PULL_REQUESTS_MAX, GITHUB_TOKEN_MAX } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('pt-BR');
const { toStatusListOptions } = await import('../mappers/statuses');
const { peersFromAwareness } = await import('../realtime/collab-presence');
const { githubCredentialFailureText, pullRequestLinkRefusalText } = await import('./github');
const { docLinkRefusalText } = await import('./item-references');
const { undoDetailPhrase } = await import('./undo');

describe('[i18n:format-pt-br] the formats of the web API layer in Portuguese', () => {
  it('[i18n:format-pt-br] limits are written with the thousands separator of the language', () => {
    expect(docLinkRefusalText('limit', 'task')).toBe(`Esta tarefa já tem ${String(TASK_DOC_LINKS_MAX)} docs ligados`);
    expect(docLinkRefusalText('limit', 'doc')).toBe(`Este doc já tem ${DOC_TASK_LINKS_MAX.toLocaleString('pt-BR')} tarefas ligadas`);
    expect(pullRequestLinkRefusalText('limit')).toContain(`já tem ${String(TASK_PULL_REQUESTS_MAX)} PRs`);
    expect(GITHUB_TOKEN_MAX).toBeGreaterThanOrEqual(1000);
    expect(githubCredentialFailureText('invalid', 'save')).toContain(`no máximo ${GITHUB_TOKEN_MAX.toLocaleString('pt-BR')} caracteres`);
  });

  it('[i18n:format-pt-br] a label in the middle of a sentence starts in lower case', () => {
    expect(undoDetailPhrase({ kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 0, time: '09:00' } })).toBe(
      'Lembrete: no dia do vencimento, às 09:00',
    );
  });

  it('[i18n:format-pt-br] lists are ordered by their location, and the tabs by name, ignoring accents and case', () => {
    const list = (id: string, location: string) => ({ id, name: location, openCount: 0, path: [], location, statuses: [], defaultStatus: {} });
    const lists = new Map([
      ['l1', list('l1', 'Zebra')],
      ['l2', list('l2', 'Água')],
      ['l3', list('l3', 'Alvo')],
    ]);
    const options = toStatusListOptions(lists, 'none');
    expect(options.map((option) => option.path)).toEqual(['Água', 'Alvo', 'Zebra']);

    const tab = (clientId: number, id: string, name: string) => ({ clientId, user: { id, name } });
    const peers = peersFromAwareness([tab(1, 'u-b', 'Bruno'), tab(2, 'u-a', 'álvaro')], 10, null);
    expect(peers.map((peer) => peer.name)).toEqual(['álvaro', 'Bruno']);
    const tied = peersFromAwareness([tab(1, 'u-2', 'Ana'), tab(2, 'u-1', 'ana'), tab(3, 'u-3', 'Ána')], 10, null);
    expect(tied.map((peer) => peer.id)).toEqual(['u-1', 'u-2', 'u-3']);
  });
});

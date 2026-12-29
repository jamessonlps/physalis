import { ChatMessageOutput, ChatTaskProposal } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { CHAT_EXPORT_NAME_MAX, chatExportNames, chatFileSlug, chatMarkdown, withoutSourceMarks } from './chat-markdown.ts';

const SP = 'America/Sao_Paulo';
const ID = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function question(n: number, markdown: string, createdAt: string, overrides: Partial<ChatMessageOutput> = {}): ChatMessageOutput {
  return ChatMessageOutput.parse({ id: ID(n), role: 'user', status: null, markdown, createdAt, context: [], feedback: null, ...overrides });
}

function answer(n: number, markdown: string, overrides: Partial<ChatMessageOutput> = {}): ChatMessageOutput {
  return ChatMessageOutput.parse({
    id: ID(n),
    role: 'assistant',
    status: 'done',
    markdown,
    createdAt: '2026-11-21T23:16:00.000Z',
    toolCalls: [],
    citations: [],
    tasks: [],
    unsupportedClaims: 0,
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    feedback: null,
    ...overrides,
  });
}

const label = (provider: string, model: string) => `${provider.toUpperCase()} ${model}`;
const render = (messages: ChatMessageOutput[], title = 'Planning for the week', timeZone = SP) => chatMarkdown({ title, timeZone, locale: 'pt-BR', messages, modelLabel: label });

const PROPOSAL = ChatTaskProposal.parse({
  proposalId: ID(900),
  listId: ID(901),
  tasks: [
    { title: 'Review the contract', description: null, dueDate: null, priority: null },
    { title: 'Send the proposal', description: 'Until Friday', dueDate: '2026-11-27', priority: 'high' },
  ],
});

describe('chatMarkdown', () => {
  it('[core:chat-markdown] the title, the start date, the questions and each turn with provider, model and the time in the time zone of the profile', () => {
    const text = render([
      question(1, "What's due this week?", '2026-11-21T23:15:00.000Z'),
      answer(2, 'TASK-12 is due [1].', { toolCalls: [{ id: 'c1', kind: 'search', label: 'Searched tasks and docs for "deadline"', status: 'done', resultCount: 2 }], citations: [{ n: 1, kind: 'task', ref: 'TASK-12', title: 'Review deadline', revision: 3, excerpt: 'Friday.', where: null, fileId: null }] }),
      question(3, 'And the next one?', '2026-11-22T14:05:00.000Z'),
      answer(4, 'Nothing.'),
    ]);

    expect(text).toBe(
      [
        '# Planning for the week',
        '',
        'Iniciada em 21/11/2026 · 2 perguntas',
        '',
        '## Pergunta (21/11/2026 20:15)',
        '',
        "What's due this week?",
        '',
        '### Resposta — ANTHROPIC claude-sonnet-5-5',
        '',
        'TASK-12 is due [1].',
        '',
        '_Ferramentas usadas: Searched tasks and docs for "deadline"_',
        '',
        '[1]: TASK-12 — Review deadline',
        '',
        '## Pergunta (22/11/2026 11:05)',
        '',
        'And the next one?',
        '',
        '### Resposta — ANTHROPIC claude-sonnet-5-5',
        '',
        'Nothing.',
        '',
      ].join('\n'),
    );
  });

  it('[core:chat-markdown] the date and time follow the time zone: the same instant, in another time zone, becomes another day', () => {
    const messages = [question(1, 'Oi', '2026-11-22T01:30:00.000Z')];
    expect(render(messages, 'T', 'America/Sao_Paulo')).toContain('Iniciada em 21/11/2026');
    expect(render(messages, 'T', 'America/Sao_Paulo')).toContain('## Pergunta (21/11/2026 22:30)');
    expect(render(messages, 'T', 'Asia/Tokyo')).toContain('Iniciada em 22/11/2026');
    expect(render(messages, 'T', 'Asia/Tokyo')).toContain('## Pergunta (22/11/2026 10:30)');
  });

  it('[core:chat-markdown] a single question, the attached context and the empty conversation', () => {
    expect(render([question(1, 'Oi', '2026-11-21T23:15:00.000Z', { context: [{ kind: 'task', id: ID(50), label: 'Review it_all *deadline*', hint: 'TASK-1' }, { kind: 'doc', id: ID(51), label: 'Notes', hint: null }] })])).toContain(
      'Iniciada em 21/11/2026 · 1 pergunta\n\n## Pergunta (21/11/2026 20:15)\n\nOi\n\n_Contexto: Review it\\_all \\*deadline\\*; Notes_\n',
    );
    expect(render([])).toBe('# Planning for the week\n\nnenhuma pergunta\n');
  });

  it('[core:chat-markdown] the superseded proposal says so (it created nothing) and a proposed task lists its files, with the name escaped', () => {
    const withFiles = ChatTaskProposal.parse({
      ...PROPOSAL,
      tasks: [{ title: 'Review the contract', description: null, dueDate: null, priority: null, files: [{ fileId: ID(70), ref: 'FILE-3', name: 'contract_*final*.pdf' }] }],
    });
    const superseded = render([answer(2, 'I propose.', { proposal: { ...withFiles, outcome: { state: 'superseded', listId: null, tasks: [] } } })]);
    expect(superseded).toContain('**Proposta de tarefas:** Substituída por uma proposta mais nova\n- Review the contract (arquivos: FILE-3 contract\\_\\*final\\*.pdf)\n');
    expect(superseded).not.toContain('Criadas');
  });

  it('[core:chat-markdown] the doc actions of the Brain come out one per line, the undone one marked and the one deleted for good only by the ref', () => {
    const archived = { actionId: ID(80), docId: ID(81), ref: 'DOC-3', title: 'Minutes', action: 'archive', state: 'applied', docState: 'archived' } as const;
    const out = render([
      answer(2, 'Done.', {
        docActions: [archived, { ...archived, actionId: ID(82), action: 'delete', state: 'undone', docState: 'active' }, { ...archived, actionId: ID(83), ref: 'DOC-4', title: 'DOC-4', docState: 'gone' }],
      }),
    ]);
    expect(out).toContain('_Ação do Brain: Arquivou DOC-3 — Minutes._\n\n_Ação do Brain: Mandou para a Lixeira DOC-3 — Minutes (desfeita)._\n\n_Ação do Brain: Arquivou DOC-4._');
    expect(render([answer(2, 'No action.')])).not.toContain('Ação do Brain');
  });

  it('[core:chat-markdown] the task proposal in its three states: pending, accepted with the refs, and discarded', () => {
    const pending = render([answer(2, 'I propose.', { proposal: { ...PROPOSAL, outcome: null } })]);
    expect(pending).toContain('**Proposta de tarefas:** Pendente\n- Review the contract\n- Send the proposal\n');

    const accepted = render([
      answer(2, 'I propose.', { proposal: { ...PROPOSAL, outcome: { state: 'accepted', listId: ID(901), tasks: [{ id: ID(60), ref: 'TASK-30', title: 'Review the contract' }, { id: ID(61), ref: 'TASK-31', title: 'Send the proposal' }] } } }),
    ]);
    expect(accepted).toContain('**Proposta de tarefas:** Criadas: TASK-30, TASK-31\n- TASK-30 — Review the contract\n- TASK-31 — Send the proposal\n');

    const discarded = render([answer(2, 'I propose.', { proposal: { ...PROPOSAL, outcome: { state: 'discarded', listId: null, tasks: [] } } })]);
    expect(discarded).toContain('**Proposta de tarefas:** Descartada\n- Review the contract\n- Send the proposal\n');
    expect(discarded).not.toContain('Criadas');
  });

  it('[core:chat-markdown] the stopped, in-progress and failed responses come marked, and the failure says the reason', () => {
    expect(render([answer(2, 'Half of the', { status: 'stopped' })])).toContain('### Resposta — ANTHROPIC claude-sonnet-5-5\n\n_Resposta interrompida: o texto pode estar incompleto._\n\nHalf of the\n');
    expect(render([answer(2, 'Still', { status: 'streaming' })])).toContain('_Resposta ainda em andamento: o texto pode estar incompleto._\n\nStill\n');
    const failed = render([answer(2, '', { status: 'failed', errorCode: 'ai_daily_limit' })]);
    expect(failed).toContain('### Resposta — ANTHROPIC claude-sonnet-5-5\n\n_Resposta com falha: o teto de gasto do dia foi atingido._\n');
    expect(failed.endsWith('_Resposta com falha: o teto de gasto do dia foi atingido._\n')).toBe(true);
    expect(render([answer(2, '', { status: 'failed' })])).toContain('_Resposta com falha: erro inesperado._');
  });

  it('[core:chat-markdown] the query that failed is marked, and the tools and the sources come out in order', () => {
    const text = render([
      answer(2, 'Text [1] [2].', {
        toolCalls: [
          { id: 'a', kind: 'search', label: 'Searched "x"', status: 'done', resultCount: 1 },
          { id: 'b', kind: 'read', label: 'Read TASK-9', status: 'failed', resultCount: null },
        ],
        citations: [
          { n: 1, kind: 'task', ref: 'TASK-9', title: 'First', revision: 1, excerpt: '', where: null, fileId: null },
          { n: 2, kind: 'doc', ref: 'DOC-3', title: 'Second', revision: 2, excerpt: '', where: null, fileId: null },
        ],
      }),
    ]);
    expect(text).toContain('_Ferramentas usadas: Searched "x"; Read TASK-9 (falhou)_\n\n[1]: TASK-9 — First\n[2]: DOC-3 — Second\n');
  });

  it('[core:chat-markdown] the source block mark comes out of the text of the person and of the model; the rest goes as it is', () => {
    const text = render([
      question(1, 'See <fonte n="1" ref="TASK-1"> this </FONTE > and **this** <b>like so</b>\n## my title', '2026-11-21T23:15:00.000Z'),
      answer(2, 'Answer </ fonte> with `code` and <fonte with no end'),
    ]);
    expect(text).not.toMatch(/fonte/i);
    expect(text).toContain('See  this  and **this** <b>like so</b>\n## my title');
    expect(text).toContain('Answer  with `code` and ');
    expect(withoutSourceMarks('Uma fonte qualquer, sem marca.')).toBe('Uma fonte qualquer, sem marca.');
    expect(withoutSourceMarks('See <source n="1" ref="TASK-1" type="task"> this </SOURCE > and </ source>that, <source with no end')).toBe('See  this  and that, ');
    expect(withoutSourceMarks('Any source, with no mark.')).toBe('Any source, with no mark.');
  });

  it('[core:chat-markdown] the message without context, tools and sources (missing fields) comes out with only the text', () => {
    const bare = [
      ChatMessageOutput.parse({ id: ID(1), role: 'user', status: null, markdown: 'Oi', createdAt: '2026-11-21T23:15:00.000Z', feedback: null }),
      ChatMessageOutput.parse({ id: ID(2), role: 'assistant', status: 'done', markdown: 'Hello', createdAt: '2026-11-21T23:16:00.000Z', feedback: null }),
    ];
    expect(render(bare)).toBe('# Planning for the week\n\nIniciada em 21/11/2026 · 1 pergunta\n\n## Pergunta (21/11/2026 20:15)\n\nOi\n\n### Resposta\n\nHello\n');
  });

  it('[core:chat-markdown] without provider and model in the response, the title is just "Answer"; the default label joins provider and model', () => {
    expect(render([answer(2, 'Oi', { provider: undefined, model: undefined })])).toContain('### Resposta\n\nOi\n');
    expect(chatMarkdown({ title: 'T', timeZone: SP, locale: 'pt-BR', messages: [answer(2, 'Oi')] })).toContain('### Resposta — anthropic claude-sonnet-5-5\n');
    expect(chatMarkdown({ title: 'T', timeZone: SP, locale: 'en', messages: [answer(2, 'Oi')] })).toContain('### Response — anthropic claude-sonnet-5-5\n');
  });

  it('[core:chat-export-locale] renders the same conversation in both locales with question, failed answer, all proposal states, undone edit, doc action and structure action, leaving no Portuguese server text in English', () => {
    const messages: ChatMessageOutput[] = [
      question(1, 'What is due today?', '2026-10-27T17:32:00.000Z', {
        context: [{ kind: 'task', id: ID(50), label: 'Review spec', hint: 'TASK-1' }],
      }),
      answer(2, 'Working on it [1].', {
        toolCalls: [
          { id: 'c1', kind: 'search', label: 'search_tasks', status: 'done', resultCount: 1 },
          { id: 'c2', kind: 'read', label: 'read_item', status: 'failed', resultCount: null },
        ],
        citations: [{ n: 1, kind: 'task', ref: 'TASK-1', title: 'Review spec', revision: 1, excerpt: '', where: null, fileId: null }],
        proposal: {
          ...PROPOSAL,
          tasks: [{ title: 'Ship patch', description: null, dueDate: null, priority: null, files: [{ fileId: ID(70), ref: 'FILE-3', name: 'notes.pdf' }] }],
          outcome: null,
        },
        edits: [
          {
            editId: ID(71),
            taskId: ID(72),
            ref: 'TASK-1',
            title: 'Review spec',
            changes: [{ field: 'priority', label: 'Priority', before: '—', after: 'Urgent' }],
            state: 'undone',
          },
        ],
        docActions: [{ actionId: ID(80), docId: ID(81), ref: 'DOC-3', title: 'Spec', action: 'archive', state: 'applied', docState: 'archived' }],
        structureActions: [
          {
            actionId: ID(82),
            action: 'move_list',
            nodeKind: 'list',
            nodeId: ID(83),
            ref: null,
            name: 'Roadmap',
            from: ['Product'],
            to: ['Product', 'Q4'],
            reordered: false,
            state: 'undone',
            nodeState: 'active',
          },
        ],
        docEdits: [{ editId: ID(84), docId: ID(85), ref: 'DOC-3', title: 'Spec', docState: 'active', edit: { status: 'failed', code: 'too_big' }, undo: null }],
      }),
      question(3, 'Anything else?', '2026-10-27T18:00:00.000Z'),
      answer(4, '', {
        status: 'failed',
        errorCode: 'ai_policy_local_only',
        proposal: { ...PROPOSAL, outcome: { state: 'discarded', listId: null, tasks: [] } },
      }),
      answer(5, 'Try again', {
        status: 'stopped',
        proposal: { ...PROPOSAL, outcome: { state: 'superseded', listId: null, tasks: [] } },
      }),
      answer(6, 'Done.', {
        status: 'streaming',
        proposal: { ...PROPOSAL, outcome: { state: 'accepted', listId: ID(901), tasks: [{ id: ID(60), ref: 'TASK-30', title: 'Ship patch' }] } },
      }),
    ];

    const en = chatMarkdown({ title: 'Sprint planning', timeZone: SP, locale: 'en', messages, modelLabel: label });
    expect(en).toContain('Started on Oct 27, 2026 · 2 questions');
    expect(en).toContain('## Question (Oct 27, 2026 2:32 PM)');
    expect(en).toContain('_Context: Review spec_');
    expect(en).toContain('### Response — ANTHROPIC claude-sonnet-5-5');
    expect(en).toContain('_Tools used: search\\_tasks; read\\_item (failed)_');
    expect(en).toContain('**Task proposal:** Pending\n- Ship patch (files: FILE-3 notes.pdf)');
    expect(en).toContain('**Task proposal:** Discarded');
    expect(en).toContain('**Task proposal:** Replaced by a newer proposal');
    expect(en).toContain('**Task proposal:** Created: TASK-30\n- TASK-30 — Ship patch');
    expect(en).toContain('**Brain edit:** TASK-1 — Review spec (undone)\n- Priority: — → Urgent');
    expect(en).toContain('_Brain action: Archived DOC-3 — Spec._');
    expect(en).toContain('_Brain action: Moved list Roadmap from Product to Product › Q4 (undone)._');
    expect(en).toContain('_Brain edit: DOC-3 — Spec (not applied to doc)._');
    expect(en).toContain('_Response failed: the Local only policy changed during the conversation._');
    expect(en).toContain('_Response stopped: the text may be incomplete._');
    expect(en).toContain('_Response still in progress: the text may be incomplete._');
    for (const portuguese of ['Iniciada em', 'Pergunta', 'Resposta', 'Contexto:', 'Ferramentas usadas:', 'falhou', 'Proposta de tarefas', 'Pendente', 'Descartada', 'Substituída', 'Criadas:', 'arquivos:', 'Edição do Brain', 'Ação do Brain', 'desfeita', 'não entrou', 'interrompida', 'andamento', 'política Só local']) {
      expect(en).not.toContain(portuguese);
    }

    const pt = chatMarkdown({ title: 'Sprint planning', timeZone: SP, locale: 'pt-BR', messages, modelLabel: label });
    expect(pt).toContain('Iniciada em 27/10/2026 · 2 perguntas');
    expect(pt).toContain('## Pergunta (27/10/2026 14:32)');
    expect(pt).toContain('### Resposta — ANTHROPIC claude-sonnet-5-5');
    expect(pt).toContain('**Proposta de tarefas:** Pendente');
    expect(pt).toContain('**Proposta de tarefas:** Descartada');
    expect(pt).toContain('**Proposta de tarefas:** Substituída por uma proposta mais nova');
    expect(pt).toContain('**Proposta de tarefas:** Criadas: TASK-30');
    expect(pt).toContain('**Edição do Brain:** TASK-1 — Review spec (desfeita)');
    expect(pt).toContain('_Ação do Brain: Arquivou DOC-3 — Spec._');
    expect(pt).toContain('_Ação do Brain: Moveu a lista Roadmap de Product para Product › Q4 (desfeita)._');
    expect(pt).toContain('_Edição do Brain: DOC-3 — Spec (não entrou no doc)._');
    expect(pt).toContain('_Resposta com falha: a política Só local mudou no meio da conversa._');

    expect(chatMarkdown({ title: 'Empty', timeZone: SP, locale: 'en', messages: [] })).toBe('# Empty\n\nno questions\n');
    expect(chatMarkdown({ title: 'One', timeZone: SP, locale: 'en', messages: [question(1, 'Hi', '2026-10-27T17:32:00.000Z')] })).toContain('Started on Oct 27, 2026 · 1 question');
    expect(chatExportNames('???', new Date('2026-10-27T17:32:00.000Z'), SP, 'en').fileName).toBe('conversation-2026-10-27.md');
    expect(chatExportNames('???', new Date('2026-10-27T17:32:00.000Z'), SP, 'pt-BR').fileName).toBe('conversa-2026-10-27.md');
  });
});

describe('exported file name', () => {
  it('[core:chat-markdown] the title without accents, only [a-z0-9-], up to 60 characters, and "conversa" when nothing is left', () => {
    expect(chatFileSlug('Planejamento da semana: ação #1!', 'pt-BR')).toBe('planejamento-da-semana-acao-1');
    expect(chatFileSlug('  --Olá, Mundo--  ', 'pt-BR')).toBe('ola-mundo');
    expect(chatFileSlug('???', 'pt-BR')).toBe('conversa');
    expect(chatFileSlug('😀', 'pt-BR')).toBe('conversa');
    expect(chatFileSlug('???', 'en')).toBe('conversation');
    expect(chatFileSlug('😀', 'en')).toBe('conversation');
    expect(chatFileSlug(`${'a'.repeat(59)} bbbbbb`, 'en')).toBe('a'.repeat(59));
    expect(chatFileSlug('x'.repeat(100), 'en')).toHaveLength(CHAT_EXPORT_NAME_MAX);
  });

  it('[core:chat-markdown] the safe name carries the start date in the time zone, and the original keeps the title', () => {
    expect(chatExportNames('Café of the Month', new Date('2026-11-22T01:30:00.000Z'), SP, 'en')).toEqual({ fileName: 'cafe-of-the-month-2026-11-21.md', displayName: 'Café of the Month-2026-11-21.md' });
    expect(chatExportNames('Café of the Month', new Date('2026-11-22T01:30:00.000Z'), 'Asia/Tokyo', 'en').fileName).toBe('cafe-of-the-month-2026-11-22.md');
  });
});

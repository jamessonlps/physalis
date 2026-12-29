import { randomUUID } from 'node:crypto';
import { ActorId, FILTER_MAX_DEPTH, FilterDraft, SpaceId, TagId, type AiListContext, type AiTaskContext, type FilterDraftGroup, type TaskType } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { runDescription, runFilter, runSubtasks, type AppActionBase } from './app-actions.ts';
import { AiOutputError, parseFilterOutput } from './app-output.ts';
import { appSystemPrompt, filterUserMessage, taskUserMessage } from './app-prompts.ts';
import { readAiEnv } from './env.ts';
import { appActionOf, fakeAppAnswer } from './fake-app.ts';
import { createFakeProvider, fakeAnswer } from './fake.ts';
import { createAiRuntime } from './runtime.ts';

const SPACE = SpaceId.parse(randomUUID());
const ME = ActorId.parse(randomUUID());
const ANA = ActorId.parse(randomUUID());
const CODEX = ActorId.parse(randomUUID());
const TAG_CLIENT = TagId.parse(randomUUID());
const TAG_VERSION = TagId.parse(randomUUID());

const budget: AppActionBase['budget'] = {
  reserveAiCall: (_context, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' }),
  settleAiCall: (_context, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
  releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
};
const base: AppActionBase = {
  runtime: createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }) }),
  budget,
  context: { workspaceId: randomUUID(), actorId: randomUUID() },
  choice: { provider: 'fake', model: 'fake-chat' },
  spaceId: SPACE,
  language: 'en',
};

const task = (over: Partial<AiTaskContext> = {}): AiTaskContext => ({
  spaceId: SPACE,
  localOnly: false,
  title: 'Fix the login.',
  taskType: 'bug',
  description: '',
  parentTitle: null,
  subtasks: [],
  checklist: [],
  comments: [],
  counts: { subtasks: 0, checklist: 0, comments: 0 },
  ...over,
});

const list: AiListContext = {
  spaceId: SPACE,
  localOnly: false,
  fields: [],
  statuses: [],
  people: [
    { id: ME, name: 'John Doe', kind: 'user', isSelf: true },
    { id: ANA, name: 'Ana Souza', kind: 'user', isSelf: false },
    { id: CODEX, name: 'Codex', kind: 'agent', isSelf: false },
  ],
  tags: [
    { id: TAG_CLIENT, name: 'client' },
    { id: TAG_VERSION, name: 'version 2.0' },
  ],
};

const TODAY = '2026-11-19';

async function filterFor(phrase: string): Promise<FilterDraftGroup | null> {
  return (await runFilter(base, list, { phrase, today: TODAY })).output.filter;
}

describe('[ai:ai-app-fake-description-and-subtasks] the fake provider writes the description and suggests the subtasks like the simulated mode', () => {
  it('[ai:ai-app-fake-description-and-subtasks] the description by type: steps of the type, "Part of", "Done when" and a title without a repeated final period', async () => {
    const bug = (await runDescription(base, task({ parentTitle: 'Launch' }))).output.markdown;
    expect(bug).toBe(
      [
        'Fix the login. Part of “Launch”.',
        '',
        '**What to do**',
        '',
        '- Reproduce the issue with a minimal case.',
        '- Fix the root cause, not just the symptom.',
        '- Cover it with a test that used to fail.',
        '',
        '**Done when** the issue no longer happens and a test covers it.',
      ].join('\n'),
    );
    const types: TaskType[] = ['task', 'improvement', 'research', 'milestone'];
    for (const taskType of types) {
      const markdown = (await runDescription(base, task({ taskType }))).output.markdown;
      expect(markdown).toContain('**What to do**');
      expect(markdown).toContain('**Done when**');
      expect(markdown).not.toContain('Part of');
      expect(markdown).not.toBe(bug);
    }
  });

  it('[ai:ai-app-fake-description-and-subtasks] with subtasks or a checklist, the steps are theirs (subtasks win over the checklist), as a sentence with a capital and a period', async () => {
    const withSubtasks = (await runDescription(base, task({ subtasks: ['reproduce the error', 'find the cause.'], checklist: ['check the log'] }))).output.markdown;
    expect(withSubtasks).toContain('- Reproduce the error.\n- Find the cause.');
    expect(withSubtasks).not.toContain('Check the log');
    const withChecklist = (await runDescription(base, task({ checklist: ['check the log'] }))).output.markdown;
    expect(withChecklist).toContain('- Check the log.');
    expect(withChecklist).not.toContain('Reproduce the issue');
  });

  it('[ai:ai-app-fake-description-and-subtasks] the subtasks by type (3 to 4), without repeating the existing ones (case-insensitive)', async () => {
    const counts: [TaskType, number][] = [['bug', 4], ['improvement', 4], ['research', 3], ['milestone', 3], ['task', 3]];
    for (const [taskType, count] of counts) {
      const { titles } = (await runSubtasks(base, task({ taskType }))).output;
      expect(titles).toHaveLength(count);
      expect(new Set(titles).size).toBe(titles.length);
    }
    const bug = (await runSubtasks(base, task())).output.titles;
    expect(bug[0]).toBe('Reproduce: Fix the login');
    const withExisting = (await runSubtasks(base, task({ subtasks: ['FIND THE ROOT CAUSE', 'reproduce: fix the login'] }))).output.titles;
    expect(withExisting).toEqual(['Fix and cover with a test', 'Check in another sample list']);
    const all = (await runSubtasks(base, task({ taskType: 'milestone', subtasks: ['List the remaining items', 'Assign an owner to each one', 'Confirm the completion criterion'] }))).output.titles;
    expect(all).toEqual([]);
  });

  it('[ai:ai-app-fake-description-and-subtasks] is deterministic (the same context gives the same reply, across different instances) and the reply is only JSON', async () => {
    const first = await runDescription(base, task({ parentTitle: 'X' }));
    const second = await runDescription({ ...base, runtime: createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }) }) }, task({ parentTitle: 'X' }));
    expect(second.output).toEqual(first.output);
    const system = appSystemPrompt('subtasks');
    const user = taskUserMessage(task(), 'en');
    expect(fakeAppAnswer(system, user)).toBe(fakeAppAnswer(system, user));
    expect(() => {
      JSON.parse(fakeAppAnswer(system, user) ?? '');
    }).not.toThrow();
    const model = createFakeProvider({ kind: 'cloud' }).languageModel('fake-chat');
    return model
      .doGenerate({ prompt: [{ role: 'system', content: system }, { role: 'user', content: [{ type: 'text', text: user }] }] })
      .then((result) => {
        expect(result.content).toEqual([{ type: 'text', text: fakeAppAnswer(system, user) }]);
      });
  });

  it('[ai:ai-app-fake-description-and-subtasks] a system text that is not one of the three actions follows the chat reply, and a context that is not JSON or does not follow the format gives a reply without JSON', () => {
    expect(appActionOf('You are an assistant.')).toBeNull();
    expect(appActionOf('')).toBeNull();
    expect(fakeAppAnswer('You are an assistant.', 'Which tasks have no assignee?')).toBeNull();
    const model = createFakeProvider({ kind: 'local' }).languageModel('fake-local-chat');
    expect(fakeAnswer('x')).toContain('I received your request');
    for (const action of ['description', 'subtasks', 'filter'] as const) {
      expect(fakeAppAnswer(appSystemPrompt(action), 'this is not JSON')).toBe('no context');
      expect(fakeAppAnswer(appSystemPrompt(action), '{"title": 3}')).toBe('no context');
    }
    return model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Which tasks have no assignee?' }] }] }).then((result) => {
      expect(JSON.stringify(result.content)).toContain('no assignee');
    });
  });
});

describe('[ai:ai-app-validated-filter] the fake provider builds the filter from the phrase like the simulated mode', () => {
  it('[ai:ai-app-validated-filter] "urgent tasks with no assignee": urgent priority AND empty assignee', async () => {
    expect(await filterFor('urgent tasks with no assignee')).toEqual({
      combinator: 'and',
      children: [
        { field: 'priority', operator: 'in', value: ['urgent'] },
        { field: 'assignee', operator: 'empty', value: null },
      ],
    });
  });

  it('[ai:ai-app-validated-filter] "overdue bugs": overdue AND type bug; "blocked high-priority tasks": high priority AND blocked', async () => {
    expect(await filterFor('overdue bugs')).toEqual({
      combinator: 'and',
      children: [
        { field: 'due', operator: 'overdue', value: null },
        { field: 'type', operator: 'in', value: ['bug'] },
      ],
    });
    expect(await filterFor('blocked high-priority tasks')).toEqual({
      combinator: 'and',
      children: [
        { field: 'priority', operator: 'in', value: ['high'] },
        { field: 'blocked', operator: 'yes', value: null },
      ],
    });
  });

  it('[ai:ai-app-validated-filter] "urgent or overdue" becomes an OR group, and "for today" uses the "today" of the request', async () => {
    expect(await filterFor('urgent or overdue')).toEqual({
      combinator: 'and',
      children: [
        {
          combinator: 'or',
          children: [
            { field: 'priority', operator: 'in', value: ['urgent'] },
            { field: 'due', operator: 'overdue', value: null },
          ],
        },
      ],
    });
    expect(await filterFor('tasks for today')).toEqual({ combinator: 'and', children: [{ field: 'due', operator: 'on', value: TODAY }] });
    expect((await filterFor('urgent and overdue'))?.children).toEqual([
      { field: 'priority', operator: 'in', value: ['urgent'] },
      { field: 'due', operator: 'overdue', value: null },
    ]);
  });

  it('[ai:ai-app-validated-filter] "my" uses the id of whoever asks (isSelf), the first name finds the person and "from agents" adds up the agents', async () => {
    expect((await filterFor('my tasks'))?.children).toEqual([{ field: 'assignee', operator: 'in', value: [ME] }]);
    expect((await filterFor('tasks of Ana'))?.children).toEqual([{ field: 'assignee', operator: 'in', value: [ANA] }]);
    expect((await filterFor('tasks of agents'))?.children).toEqual([{ field: 'assignee', operator: 'in', value: [CODEX] }]);
    expect((await filterFor("my bugs and Ana's from agents"))?.children).toEqual([
      { field: 'type', operator: 'in', value: ['bug'] },
      { field: 'assignee', operator: 'in', value: [ME, ANA, CODEX] },
    ]);
  });

  it('[ai:ai-app-validated-filter] status, priority without a value, tags by name (with symbols), text between quotes and the types', async () => {
    expect((await filterFor('unblocked'))?.children).toEqual([{ field: 'blocked', operator: 'no', value: null }]);
    expect((await filterFor('completed'))?.children).toEqual([{ field: 'status-group', operator: 'in', value: ['closed'] }]);
    expect((await filterFor('in progress'))?.children).toEqual([{ field: 'status-group', operator: 'in', value: ['active'] }]);
    expect((await filterFor('open'))?.children).toEqual([{ field: 'status-group', operator: 'not-in', value: ['closed'] }]);
    expect((await filterFor('no priority'))?.children).toEqual([{ field: 'priority', operator: 'in', value: ['none'] }]);
    expect((await filterFor('improvements, research and milestones'))?.children).toEqual([{ field: 'type', operator: 'in', value: ['improvement', 'research', 'milestone'] }]);
    expect((await filterFor('with the tag client'))?.children).toEqual([{ field: 'tag', operator: 'in', value: [TAG_CLIENT] }]);
    expect((await filterFor('with the tag version 2.0'))?.children).toEqual([{ field: 'tag', operator: 'in', value: [TAG_VERSION] }]);
    expect(await filterFor('with the tag version 2x0')).toBeNull();
    expect((await filterFor('title with “login social”'))?.children).toEqual([{ field: 'title', operator: 'contains', value: 'login social' }]);
  });

  it('[ai:ai-app-validated-filter] a phrase with no recognized criterion gives filter: null, and what the fake returns passes the FilterDraft', async () => {
    expect(await filterFor('anything interesting')).toBeNull();
    for (const phrase of ['urgent or overdue', 'my blocked bugs', 'no assignee with “x”']) {
      const filter = await filterFor(phrase);
      expect(FilterDraft.safeParse(filter).success).toBe(true);
    }
    expect(fakeAppAnswer(appSystemPrompt('filter'), filterUserMessage(list, 'nothing', TODAY))).toBe('{"filter":null}');
  });

  it('[ai:ai-app-validated-filter] a FilterDraft outside the format, an operator outside the table and too much depth are refused', () => {
    const refusedOnes = [
      '{"filter": {"combinator": "and"}}',
      '{"filter": {"combinator": "and", "children": [{"field": "priority", "operator": "similar", "value": null}]}}',
      '{"filter": {"combinator": "and", "children": [{"field": "made-up", "operator": "in", "value": []}]}}',
      '{"filter": {"combinator": "and", "children": [{"field": "priority", "operator": "in", "value": ["urgent"], "id": "a"}]}}',
      '{"filter": {"kind": "group", "id": "x", "combinator": "and", "children": []}}',
      '{"filter": null, "extra": 1}',
      '{}',
      JSON.stringify({ filter: deep(FILTER_MAX_DEPTH + 1) }),
    ];
    for (const text of refusedOnes) expect(() => parseFilterOutput(text)).toThrow(AiOutputError);
    expect(parseFilterOutput(JSON.stringify({ filter: deep(FILTER_MAX_DEPTH) })).filter).toEqual(deep(FILTER_MAX_DEPTH));
    expect(parseFilterOutput('```json\n{"filter": null}\n```').filter).toBeNull();
  });

  it('[ai:app-language] English filter phrases match the same filter drafts as Portuguese', async () => {
    expect(await filterFor('urgent unassigned tasks')).toEqual({
      combinator: 'and',
      children: [
        { field: 'priority', operator: 'in', value: ['urgent'] },
        { field: 'assignee', operator: 'empty', value: null },
      ],
    });
    expect(await filterFor('urgent or overdue')).toEqual({
      combinator: 'and',
      children: [
        {
          combinator: 'or',
          children: [
            { field: 'priority', operator: 'in', value: ['urgent'] },
            { field: 'due', operator: 'overdue', value: null },
          ],
        },
      ],
    });
    expect(await filterFor('due today high priority blocked')).toEqual({
      combinator: 'and',
      children: [
        { field: 'priority', operator: 'in', value: ['high'] },
        { field: 'due', operator: 'on', value: TODAY },
        { field: 'blocked', operator: 'yes', value: null },
      ],
    });
    expect((await filterFor('my bugs from agents and Ana'))?.children).toEqual([
      { field: 'type', operator: 'in', value: ['bug'] },
      { field: 'assignee', operator: 'in', value: [ME, ANA, CODEX] },
    ]);
    expect((await filterFor('unblocked'))?.children).toEqual([{ field: 'blocked', operator: 'no', value: null }]);
    expect((await filterFor('completed'))?.children).toEqual([{ field: 'status-group', operator: 'in', value: ['closed'] }]);
    expect((await filterFor('in progress'))?.children).toEqual([{ field: 'status-group', operator: 'in', value: ['active'] }]);
    expect((await filterFor('open'))?.children).toEqual([{ field: 'status-group', operator: 'not-in', value: ['closed'] }]);
    expect((await filterFor('no priority'))?.children).toEqual([{ field: 'priority', operator: 'in', value: ['none'] }]);
    expect((await filterFor('improvements, research and milestones'))?.children).toEqual([{ field: 'type', operator: 'in', value: ['improvement', 'research', 'milestone'] }]);
  });
});

describe('[ai:app-language] fake provider description and subtasks in en and pt-BR', () => {
  const enBase: AppActionBase = { ...base, language: 'en' };

  it('[ai:app-language] returns English description and subtasks when language is en', async () => {
    const enTask = task({ title: 'Fix login.', parentTitle: 'Launch' });
    const desc = (await runDescription(enBase, enTask)).output.markdown;
    expect(desc).toBe(
      [
        'Fix login. Part of “Launch”.',
        '',
        '**What to do**',
        '',
        '- Reproduce the issue with a minimal case.',
        '- Fix the root cause, not just the symptom.',
        '- Cover it with a test that used to fail.',
        '',
        '**Done when** the issue no longer happens and a test covers it.',
      ].join('\n'),
    );

    const titles = (await runSubtasks(enBase, enTask)).output.titles;
    expect(titles).toEqual(['Reproduce: Fix login', 'Find the root cause', 'Fix and cover with a test', 'Check in another sample list']);

    const filtered = (await runSubtasks(enBase, task({ title: 'Fix login.', subtasks: ['FIND THE ROOT CAUSE'] }))).output.titles;
    expect(filtered).toEqual(['Reproduce: Fix login', 'Fix and cover with a test', 'Check in another sample list']);
  });

  it('[ai:app-language] returns the description and the subtasks in Portuguese when language is pt-BR', async () => {
    const ptBase: AppActionBase = { ...base, language: 'pt-BR' };
    const ptTask = task({ title: 'Fix login.', parentTitle: 'Launch', taskType: 'research' });
    const desc = (await runDescription(ptBase, ptTask)).output.markdown;
    expect(desc).toContain('Fix login. Faz parte de “Launch”.\n\n**O que fazer**');
    expect(desc).toContain('**Pronto quando** a decisão está escrita');
    expect((await runSubtasks(ptBase, ptTask)).output.titles).toEqual(['Listar as perguntas: Fix login', 'Comparar as opções', 'Escrever a decisão']);
  });
});

function deep(levels: number): FilterDraftGroup {
  let group: FilterDraftGroup = { combinator: 'and', children: [{ field: 'blocked', operator: 'yes', value: null }] };
  for (let level = 0; level < levels; level += 1) group = { combinator: 'or', children: [group] };
  return group;
}

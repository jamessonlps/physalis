import { describe, expect, it } from 'vitest';
import { CHAT_SYSTEM_HEADER } from './chat-prompt.ts';
import { fakeChatStep, fakeProposalTitles, type FakeChatStep } from './fake-chat.ts';

const SPACE = '019a0000-0000-7000-8000-000000001001';
const OTHER_SPACE = '019a0000-0000-7000-8000-000000001002';
const FOLDER = '019a0000-0000-7000-8000-000000002001';
const LIST = '019a0000-0000-7000-8000-000000003001';

type Results = readonly (readonly [string, string])[];

function step(question: string, results: Results = []): FakeChatStep {
  return fakeChatStep(
    [
      { role: 'system', content: CHAT_SYSTEM_HEADER },
      { role: 'user', content: [{ type: 'text', text: question }] },
      ...results.map(([toolName, value], index) => ({
        role: 'tool' as const,
        content: [{ type: 'tool-result' as const, toolCallId: `fake-call-${String(index + 1)}`, toolName, output: { type: 'text' as const, value } }],
      })),
    ],
    () => 'intent',
  );
}

const call = (question: string, results: Results = []): [string, unknown] => {
  const next = step(question, results);
  if (next.kind !== 'tool') throw new Error(`no tool call: ${next.text}`);
  return [next.toolName, JSON.parse(next.input)];
};

const reply = (question: string, results: Results): string => {
  const next = step(question, results);
  if (next.kind !== 'text') throw new Error(`no reply: ${next.toolName}`);
  return next.text;
};

describe('[ai:chat-fake-english] the fake provider also in English', () => {
  it('[ai:chat-fake-english] the date of today, in the format of the language of the phrase', () => {
    const now: Results = [['get_current_time', 'Now: Saturday, Nov 21, 2026, 12:00 (2026-11-21T12:00-03:00). Time zone: America/Sao_Paulo (UTC-03:00), the one of the profile.']];
    for (const question of ['What day is it today?', 'what day is today', 'What day is it?']) {
      expect(call(question)).toEqual(['get_current_time', {}]);
      expect(reply(question, now)).toBe('Today is Saturday, Nov 21, 2026.');
    }
  });

  it('[ai:chat-fake-english] create tasks, with the default titles and "tomorrow"', () => {
    expect(fakeProposalTitles('create tasks')).toEqual(['Task 1', 'Task 2', 'Task 3']);
    expect(fakeProposalTitles('create tasks')).toEqual(['Task 1', 'Task 2', 'Task 3']);
    expect(fakeProposalTitles('no phrase of the script')).toEqual(['Task 1', 'Task 2', 'Task 3']);
    const question = 'create tasks: Review the contract tomorrow';
    expect(call(question)).toEqual(['get_session', {}]);
    const session: Results = [['get_session', `Open page: list "Projects"\nList id: ${LIST}`]];
    expect(call(question, session)).toEqual(['calculate_dates', { items: [{ label: 'Task 1', steps: [{ op: 'add', unit: 'day', amount: 1 }] }] }]);
    const dated: Results = [...session, ['calculate_dates', 'Today: Saturday, Nov 21, 2026 (2026-11-21)\nTask 1: Sunday, Nov 22, 2026 (2026-11-22)']];
    expect(call(question, dated)).toEqual(['propose_tasks', { listId: LIST, tasks: [{ title: 'Review the contract', dueDate: '2026-11-22' }] }]);
    expect(reply(question, [['propose_tasks', 'Proposal recorded']])).toBe('I proposed 1 task. Check and accept it in the conversation.');
    expect(reply('create tasks', [['propose_tasks', 'Proposal recorded']])).toBe('I proposed 3 tasks. Check and accept them in the conversation.');
  });

  it('[ai:chat-fake-english] change a task: the status, the due date, the refusal and the task not found', () => {
    const read: Results = [['read_item', 'Revision: 4']];
    expect(call('change TASK-12 to Done.')).toEqual(['read_item', { ref: 'TASK-12' }]);
    expect(call('change TASK-12 to Done.', read)).toEqual(['update_task', { ref: 'TASK-12', expectedRevision: 4, changes: { status: 'Done' } }]);
    expect(call('change TASK-12 to tomorrow', read)).toEqual(['calculate_dates', { items: [{ label: 'Due date', steps: [{ op: 'add', unit: 'day', amount: 1 }] }] }]);
    expect(reply('change TASK-12 to Done', [...read, ['update_task', 'Edited TASK-12 (revision is now 5)']])).toBe('I changed TASK-12.');
    expect(reply('change TASK-12 to Done', [...read, ['update_task', 'The task TASK-12 was not found.']])).toBe('I did not change TASK-12: The task TASK-12 was not found.');
    expect(reply('change TASK-99 to Done', [['read_item', 'Not found.']])).toBe('I did not find TASK-99.');
  });

  it('[ai:chat-fake-english] edit a doc: replace, delete, the refusal and the doc not found', () => {
    const read: Results = [['read_item', '<source n="1" ref="DOC-3" type="doc">\nPlan\n</source>']];
    expect(call('replace "a" with "b" in DOC-3', read)).toEqual(['edit_doc', { ref: 'DOC-3', edits: [{ oldText: 'a', newText: 'b' }] }]);
    expect(call('delete "a" from doc DOC-3', read)).toEqual(['edit_doc', { ref: 'DOC-3', edits: [{ oldText: 'a', newText: '' }] }]);
    expect(reply('delete "a" in DOC-3', [...read, ['edit_doc', 'Sent the edit of DOC-3 (Plan)']])).toBe('I edited DOC-3. [1]');
    expect(reply('delete "a" in DOC-3', [...read, ['edit_doc', 'The doc DOC-3 is archived.']])).toBe('I did not edit DOC-3: The doc DOC-3 is archived.');
    expect(reply('delete "a" in DOC-9', [['read_item', 'Not found.']])).toBe('I did not find DOC-9.');
  });

  it('[ai:chat-fake-english] the doc lifecycle and the link with a task', () => {
    for (const [question, tool] of [
      ['archive DOC-3', 'archive_doc'],
      ['move DOC-3 to the trash', 'delete_doc'],
      ['restore DOC-3 from Trash', 'restore_doc_from_trash'],
      ['restore DOC-3', 'restore_doc'],
    ] as const) {
      expect(call(question)).toEqual([tool, { ref: 'DOC-3' }]);
      expect(reply(question, [[tool, 'DOC-3 ("Plan") went to Archived.']])).toBe('Done in DOC-3.');
      expect(reply(question, [[tool, 'The doc DOC-3 was not found.']])).toBe('I did nothing in DOC-3: The doc DOC-3 was not found.');
    }
    expect(call('link doc DOC-5 to task TASK-12')).toEqual(['link_doc', { ref: 'TASK-12', docRef: 'DOC-5' }]);
    expect(reply('link the doc DOC-5 to the task TASK-12', [['link_doc', 'Linked the doc DOC-5 to the task TASK-12.']])).toBe('I linked DOC-5 to TASK-12.');
    expect(reply('unlink doc DOC-5 from task TASK-12', [['unlink_doc', 'Unlinked the doc DOC-5 from the task TASK-12.']])).toBe('I unlinked DOC-5 from TASK-12.');
    expect(reply('unlink doc DOC-5 from task TASK-12', [['unlink_doc', 'Nothing was changed.']])).toBe('I did nothing in TASK-12: Nothing was changed.');
  });

  it('[ai:chat-fake-english] organize the structure', () => {
    const tree: Results = [
      ['list_hierarchy', [`- space "Home" (id ${SPACE})`, `- folder "Home › Works" (id ${FOLDER}, space ${SPACE})`, `- list "Home › Works › Shopping" (id ${LIST}, space ${SPACE})`, `- space "Job" (id ${OTHER_SPACE})`].join('\n')],
    ];
    expect(call('create folder "Rooms" in "Works"', tree)).toEqual(['create_folder', { name: 'Rooms', spaceId: SPACE, parentFolderId: FOLDER }]);
    expect(call('move the list "Shopping" to "Job"', tree)).toEqual(['move_list', { listId: LIST, spaceId: OTHER_SPACE, folderId: null }]);
    expect(call('move folder "Works" to "Job"', tree)).toEqual(['move_folder', { folderId: FOLDER, spaceId: OTHER_SPACE, parentFolderId: null }]);
    expect(call('reorder space "Job" after "Home"', tree)).toEqual(['reorder_space', { spaceId: OTHER_SPACE, beforeSpaceId: SPACE }]);
    expect(call('move doc "Minutes" to "Job"', tree)).toEqual(['list_docs', { query: 'Minutes' }]);
    expect(call('move doc "Minutes" to "Job"', [...tree, ['list_docs', '- DOC-7: "Minutes", changed on 2026-11-30']])).toEqual(['move_doc', { doc: 'DOC-7', location: { kind: 'space', id: OTHER_SPACE } }]);
    expect(reply('create folder "Rooms" in "Works"', [...tree, ['create_folder', '"Rooms": folder created in Home › Works.']])).toBe('Done in "Rooms".');
    expect(reply('create folder "Rooms" in "Works"', [...tree, ['create_folder', 'This is turned off.']])).toBe('I did nothing in "Rooms": This is turned off.');
    expect(reply('move list "Fair" to "Job"', tree)).toBe('I did not find "Fair" or "Job".');
  });

  it('[ai:chat-fake-english] "wait until stopped" holds the reply and "made-up source" adds what does not exist', () => {
    const found: Results = [['search', 'Not found.']];
    expect(step('wait until stopped', found)).toMatchObject({ kind: 'text', hold: true });
    expect(reply('a made-up source, please', found)).toContain('[99]');
  });
});

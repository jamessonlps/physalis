import { sampleDetail } from '#fixtures/tasks';

import type { Meta, StoryObj } from '../storybook/csf';
import { MarkdownText } from './markdown';

const meta = {
  title: 'Domain/MarkdownText',
  component: MarkdownText,
  args: { children: sampleDetail.descriptionMd },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof MarkdownText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Description: Story = { name: 'Task description' };

export const Prose: Story = {
  name: 'Full prose',
  args: {
    children: [
      '# Obsidian import',
      '',
      'The session reads the vault and creates **one task per note** with `#task`. Links between notes become [refs](https://example.com) and the frontmatter becomes fields.',
      '',
      '## How each note becomes a task',
      '',
      '1. The title comes from the file name.',
      '2. The first checklist becomes subtasks.',
      '3. Dates in the Oct 27, 2026 format become the due date.',
      '',
      '> Notes without `#task` stay as docs in v1.',
      '',
      '### Example call',
      '',
      '```ts',
      "await createTask({ listId: 'l-backend', title: 'Read the vault', expectedRevision: 3 });",
      '```',
      '',
      '| Field | Source |',
      '| --- | --- |',
      '| Due date | `due:` in the frontmatter |',
      '| Priority | `priority:` in the frontmatter |',
      '',
      '---',
      '',
      'Questions go to TASK-112.',
    ].join('\n'),
  },
};

export const DocRefs: Story = {
  name: 'Doc refs',
  args: {
    children: 'The work is in TASK-118 and the context in DOC-3. Inside code, `DOC-3` stays as is.',
    refs: true,
    docRefs: true,
    onOpenRef: () => undefined,
  },
};

export const DocRefsWithTitle: Story = {
  name: 'Doc refs with title',
  args: {
    refs: true,
    docRefs: true,
    refTitles: { 'DOC-2': 'Hybrid search: decisions', 'DOC-3': 'Architecture meeting' },
    onOpenRef: () => undefined,
    children: 'The decision is in DOC-2 and the minutes in DOC-3, which depends on TASK-104. DOC-77 stays only as code.',
  },
};

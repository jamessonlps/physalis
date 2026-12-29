import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CodeBlock } from './code-block';

const meta = {
  title: 'Domain/CodeBlock',
  component: CodeBlock,
  args: { code: '', onCopy: logAction('onCopy') },
  decorators: [
    (Story) => (
      <div className="max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CodeBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TypeScript: Story = {
  name: 'TypeScript',
  args: {
    language: 'ts',
    code: [
      "// Expected revision: without it, the conflict isn't detected.",
      'export async function updateTask(id: string, patch: TaskPatch, expectedRevision: number) {',
      "  const row = await db.one('select revision from tasks where id = $1', [id]);",
      '  if (row.revision !== expectedRevision) throw new RevisionConflict(id, 3);',
      '  return applyPatch(id, patch);',
      '}',
    ].join('\n'),
  },
};

export const Sql: Story = {
  name: 'SQL',
  args: {
    language: 'sql',
    code: [
      'select c.item_id, c.text, 1 - (c.embedding <=> $1) as score',
      'from chunks c',
      "where c.workspace_id = $2 and c.kind = 'task'",
      'order by c.embedding <=> $1',
      'limit 8;',
    ].join('\n'),
  },
};

export const Terminal: Story = {
  args: { language: 'bash', code: 'pnpm --filter @physalis/web run build\npnpm run check' },
};

export const NoLanguage: Story = {
  name: 'No language',
  args: { code: 'TASK-103 · revision 4 · Durable idempotency in create_task' },
};

export const NoCopy: Story = {
  name: 'Without Copy button',
  render: () => <CodeBlock language="json" code={'{\n  "ref": "TASK-103",\n  "revision": 4,\n  "degraded": false\n}'} />,
};

export const LongLine: Story = {
  name: 'Long line',
  args: {
    language: 'ts',
    code: "const result = await brain.search({ query: 'which Backend tasks have no assignee and are due this week', layers: ['sql', 'lexical', 'vector'], limit: 20 });",
  },
};

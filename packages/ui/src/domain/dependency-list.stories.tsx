import { dependencyCandidates, sampleDependencies } from '#fixtures/workspace';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DependencyList } from './dependency-list';

const meta = {
  title: 'Domain/DependencyList',
  component: DependencyList,
  args: {
    items: sampleDependencies,
    ownRef: 'TASK-118',
    candidates: dependencyCandidates,
    onChange: logAction('onChange'),
    onOpenTask: logAction('onOpenTask'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-panel">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DependencyList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const BlocksOnly: Story = {
  name: 'Blocks only',
  args: { items: sampleDependencies.filter((item) => item.kind === 'blocked-by') },
};

export const Empty: Story = { args: { items: [] } };

export const ReadOnly: Story = {
  name: 'Read only',
  render: (args) => <DependencyList items={args.items} ownRef={args.ownRef} />,
};

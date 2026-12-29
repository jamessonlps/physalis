import { docLinkTargets, taskLinkTargets } from '#fixtures/references';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ItemLinkPicker } from './item-link-picker';

const meta = {
  title: 'Domain/ItemLinkPicker',
  component: ItemLinkPicker,
  parameters: { layout: 'padded' },
  args: {
    kind: 'doc',
    candidates: docLinkTargets,
    existing: [],
    onAdd: logAction('onAdd'),
    defaultOpen: true,
  },
  decorators: [
    (Story) => (
      <div className="flex min-h-96 justify-end">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ItemLinkPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Docs: Story = {};

export const Tasks: Story = { args: { kind: 'task', candidates: taskLinkTargets } };

export const Searching: Story = {
  args: { defaultQuery: 'search', candidates: [], search: { onQueryChange: logAction('onQueryChange'), loading: true } },
};

export const NoResults: Story = {
  name: 'No results',
  args: { defaultQuery: 'zzz', candidates: [], search: { onQueryChange: logAction('onQueryChange') } },
};

export const Invalid: Story = {
  args: { defaultQuery: 'search', candidates: [], search: { onQueryChange: logAction('onQueryChange'), error: true, onRetry: logAction('onRetry') } },
};

export const AlreadyLinked: Story = { name: 'Already linked', args: { existing: ['DOC-2', 'DOC-3'] } };

export const TasksWithoutTerm: Story = {
  name: 'Tasks with no term',
  args: { kind: 'task', candidates: [], search: { onQueryChange: logAction('onQueryChange') } },
};

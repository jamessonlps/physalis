import { dependencyCandidates, sampleDependencies } from '#fixtures/workspace';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DependencyPicker } from './dependency-picker';

const meta = {
  title: 'Domain/DependencyPicker',
  component: DependencyPicker,
  parameters: { layout: 'padded' },
  args: {
    candidates: dependencyCandidates,
    ownRef: 'TASK-118',
    existing: sampleDependencies,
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
} satisfies Meta<typeof DependencyPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Blocks: Story = { args: { defaultKind: 'blocks' } };

export const Related: Story = { args: { defaultKind: 'related' } };

export const Search: Story = { name: 'Search by title', args: { defaultQuery: 'obsidian' } };

export const NoResult: Story = { name: 'No result', args: { defaultQuery: 'zzz' } };

export const Closed: Story = { args: { defaultOpen: false } };

export const SearchingOnServer: Story = {
  name: 'Searching the server',
  args: { defaultQuery: 'obsidian', candidates: [], search: { onQueryChange: logAction('onQueryChange'), loading: true } },
};

export const HasMoreTasks: Story = {
  name: 'There are more tasks',
  args: { search: { onQueryChange: logAction('onQueryChange'), hasMore: true } },
};

export const NotLoaded: Story = {
  name: "Didn't load",
  args: { candidates: [], search: { onQueryChange: logAction('onQueryChange'), error: true, onRetry: logAction('onRetry') } },
};

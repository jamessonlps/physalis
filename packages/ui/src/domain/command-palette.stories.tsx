import { listOptions, paletteDocs, paletteRecent, paletteTasks } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CommandPalette } from './command-palette';

const meta = {
  title: 'Domain/CommandPalette',
  component: CommandPalette,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    tasks: paletteTasks,
    docs: paletteDocs,
    lists: listOptions,
    recent: paletteRecent,
    onOpenTask: logAction('onOpenTask'),
    onOpenDoc: logAction('onOpenDoc'),
    onOpenList: logAction('onOpenList'),
    onCreateTask: logAction('onCreateTask'),
    createTaskHint: 'in Backend',
    onOpenSearch: logAction('onOpenSearch'),
    onShowShortcuts: logAction('onShowShortcuts'),
    listenForShortcut: false,
  },
} satisfies Meta<typeof CommandPalette>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const SearchingTask: Story = { name: 'Searching task', args: { defaultQuery: 'review' } };

export const ByRef: Story = { name: 'By ref', args: { defaultQuery: 'TASK-118' } };

export const UnknownRef: Story = { name: 'Nonexistent ref', args: { defaultQuery: 'TASK-999' } };

export const NoResults: Story = { name: 'No results', args: { defaultQuery: 'pgvector' } };

export const DocRef: Story = { name: 'Doc ref', args: { defaultQuery: 'doc-99' } };

export const Searching: Story = {
  args: { defaultQuery: 'review', tasks: [], docs: [], loading: true, onQueryChange: logAction('onQueryChange') },
};

export const AppResults: Story = {
  name: 'App results',
  args: { defaultQuery: 'conflict', tasks: paletteTasks.slice(0, 3), onQueryChange: logAction('onQueryChange') },
};

export const TasksAndDocs: Story = {
  name: 'Tasks and docs',
  args: { defaultQuery: 'revis', tasks: paletteTasks.slice(0, 3), docs: paletteDocs, onQueryChange: logAction('onQueryChange') },
};

export const SemanticUnavailable: Story = {
  name: 'Search by meaning unavailable',
  args: { defaultQuery: 'revis', tasks: paletteTasks.slice(0, 3), docs: paletteDocs.slice(0, 1), degraded: true, onQueryChange: logAction('onQueryChange') },
};

export const NoAppResults: Story = {
  name: 'No results from the app',
  args: { defaultQuery: 'pgvector', tasks: [], docs: [], onQueryChange: logAction('onQueryChange') },
};

export const SearchFailed: Story = {
  name: 'Search error',
  args: { defaultQuery: 'review', tasks: [], docs: [], error: true, onRetry: logAction('onRetry'), onQueryChange: logAction('onQueryChange') },
};

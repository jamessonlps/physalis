import { useState } from 'react';

import { sampleSpaces, sampleSpacesWithSubfolders } from '#fixtures/tasks';
import type { HierarchyTarget } from '#lib/domain';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { HierarchyPicker } from './hierarchy-picker';

const meta = {
  title: 'Domain/HierarchyPicker',
  component: HierarchyPicker,
  args: { spaces: sampleSpaces, value: null, label: 'Destination root', onChange: logAction('onChange') },
} satisfies Meta<typeof HierarchyPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

function Live({
  initial,
  defaultOpen = false,
  selectable,
  spaces = sampleSpaces,
}: {
  initial: HierarchyTarget | null;
  defaultOpen?: boolean;
  selectable?: readonly HierarchyTarget['kind'][];
  spaces?: typeof sampleSpaces;
}) {
  const [value, setValue] = useState<HierarchyTarget | null>(initial);
  return (
    <div className="max-w-80">
      <HierarchyPicker
        label="Destination root"
        placeholder="Choose space, folder, or list"
        spaces={spaces}
        value={value}
        defaultOpen={defaultOpen}
        onChange={setValue}
        {...(selectable ? { selectable } : {})}
      />
    </div>
  );
}

export const Default: Story = { name: 'Default', render: () => <Live initial={{ kind: 'folder', id: 'f-research' }} /> };

export const NoSelection: Story = { name: 'No choice', render: () => <Live initial={null} /> };

export const Open: Story = { render: () => <Live initial={{ kind: 'folder', id: 'f-research' }} defaultOpen /> };

export const ListsOnly: Story = {
  name: 'Lists only',
  render: () => <Live initial={{ kind: 'list', id: 'l-backend' }} selectable={['list']} defaultOpen />,
};

export const WithSubfolders: Story = {
  name: 'With subfolders',
  render: () => <Live initial={{ kind: 'list', id: 'l-renewals' }} spaces={sampleSpacesWithSubfolders} defaultOpen />,
};

const MOVED_FOLDER_REASONS: Readonly<Record<string, string>> = { 'f-clients': 'This is the same folder', 'f-active': 'Inside the folder you are moving', 'f-2025-s2': 'Goes past the limit of 4 levels', 'f-2025-dec': 'Goes past the limit of 4 levels' };

export const WithDisabledTargets: Story = {
  name: 'With disabled destinations',
  render: () => (
    <div className="max-w-80">
      <HierarchyPicker
        label="Destination"
        placeholder="Choose a destination"
        spaces={sampleSpacesWithSubfolders}
        value={null}
        selectable={['space', 'folder']}
        disabledReason={(target) => (target.kind === 'space' && target.id === 'sp-work' ? 'Already here' : (MOVED_FOLDER_REASONS[target.id] ?? null))}
        defaultOpen
        onChange={logAction('onChange')}
      />
    </div>
  ),
};

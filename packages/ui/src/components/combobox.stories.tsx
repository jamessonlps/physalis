import { ListIcon } from 'lucide-react';
import { useState } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Combobox, type ComboboxOption } from './combobox';

const LISTS: ComboboxOption[] = [
  { value: 'backend', label: 'Backend', description: 'Physalis › v0.0', icon: <ListIcon className="size-4 text-muted-foreground" /> },
  { value: 'interface', label: 'Interface', description: 'Physalis › v0.0', icon: <ListIcon className="size-4 text-muted-foreground" /> },
  { value: 'brain', label: 'Brain and search', description: 'Physalis › Research', icon: <ListIcon className="size-4 text-muted-foreground" /> },
  { value: 'renovation', label: 'Office renovation', description: 'Personal › Home', icon: <ListIcon className="size-4 text-muted-foreground" /> },
  { value: 'readings', label: 'Readings', description: 'Personal › Studies', icon: <ListIcon className="size-4 text-muted-foreground" /> },
];

const meta = {
  title: 'Primitives/Combobox',
  component: Combobox,
  args: { options: LISTS, label: 'List', placeholder: 'Choose list', searchPlaceholder: 'Search lists', value: null, onChange: () => undefined },
} satisfies Meta<typeof Combobox>;

export default meta;
type Story = StoryObj<typeof meta>;

function Single({ defaultOpen = false, initial = 'backend' }: { defaultOpen?: boolean; initial?: string | null }) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <div className="max-w-64">
      <Combobox
        options={LISTS}
        label="List"
        placeholder="Choose list"
        searchPlaceholder="Search lists"
        value={value}
        onChange={setValue}
        defaultOpen={defaultOpen}
      />
    </div>
  );
}

function Multiple({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const [value, setValue] = useState<string[]>(['backend', 'interface', 'brain']);
  return (
    <div className="max-w-64">
      <Combobox
        multiple
        options={LISTS}
        label="Lists"
        placeholder="All lists"
        searchPlaceholder="Search lists"
        value={value}
        onChange={setValue}
        defaultOpen={defaultOpen}
      />
    </div>
  );
}

function Creatable() {
  const [options, setOptions] = useState<ComboboxOption[]>([
    { value: 'a-claude', label: 'Claude Code' },
    { value: 'a-codex', label: 'Codex' },
  ]);
  const [value, setValue] = useState<string | null>(null);
  return (
    <div className="max-w-64">
      <Combobox
        options={options}
        label="Agent"
        placeholder="Choose agent"
        searchPlaceholder="Search or create agent"
        createLabel="Create agent"
        value={value}
        onChange={setValue}
        onCreate={(name) => {
          const id = `a-${name.toLowerCase().replace(/\s+/g, '-')}`;
          setOptions((current) => [...current, { value: id, label: name }]);
          setValue(id);
        }}
        defaultOpen
      />
    </div>
  );
}

export const Default: Story = { name: 'Default', render: () => <Single /> };

export const Open: Story = { render: () => <Single defaultOpen /> };

export const NoSelection: Story = { name: 'No choice', render: () => <Single initial={null} /> };

export const MultipleSelections: Story = { name: 'Multiple choices', render: () => <Multiple defaultOpen /> };

export const CreateOption: Story = { name: 'Create option', render: () => <Creatable /> };

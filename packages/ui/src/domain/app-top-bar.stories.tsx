import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AppTopBar } from './app-top-bar';
import { SimulationMenu } from './simulation-menu';

const meta = {
  title: 'Domain/AppTopBar',
  component: AppTopBar,
  parameters: { layout: 'fullscreen' },
  args: { onSearch: logAction('onSearch') },
  decorators: [
    (Story) => (
      <header className="flex h-12 items-center gap-2 border-b border-border bg-background px-4">
        <Story />
      </header>
    ),
  ],
} satisfies Meta<typeof AppTopBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithSimulation: Story = {
  name: 'With the Simulate menu',
  args: {
    actions: (
      <SimulationMenu
        value={{ slow: true, degradedSearch: false, listError: false, loadMoreError: false, uploadFails: false, aiError: false, agentEditsDocs: false }}
        onChange={logAction('onChange')}
        onReset={logAction('onReset')}
      />
    ),
  },
};

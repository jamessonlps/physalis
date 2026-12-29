import { Button } from '#components/button';
import { WIDE_STORY } from '#fixtures/viewports';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import type { Meta, StoryObj } from '../storybook/csf';
import { SettingsLayout, SettingsSectionsProvider } from './settings-layout';

const meta = {
  title: 'Patterns/SettingsLayout',
  component: SettingsLayout,
  parameters: { layout: 'fullscreen' },
  args: {
    section: 'connections',
    description: 'Each section has its own page; the navigation stays on the left.',
    actions: <Button>Section action</Button>,
    children: (
      <div className="rounded-lg border border-dashed border-input px-4 py-12 text-center text-sm text-muted-foreground">
        Section content
      </div>
    ),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof SettingsLayout>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithPath: Story = {
  name: 'With path',
  args: {
    section: 'connections',
    title: 'Claude Code on the laptop',
    breadcrumb: [{ label: 'Connections', to: { kind: 'settings', section: 'connections' } }],
  },
};

export const SoOV00: Story = {
  name: 'v0.0 only',
  args: { section: 'connections' },
  decorators: [
    (Story) => (
      <SettingsSectionsProvider sections={['appearance', 'connections']}>
        <Story />
      </SettingsSectionsProvider>
    ),
  ],
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const WideScreen: Story = { name: 'Wide screen', ...WIDE_STORY };

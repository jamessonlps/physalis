import { useState } from 'react';

import type { Theme } from '#components/theme-provider';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AppearanceSettingsScreen } from './appearance-settings-screen';

function Live({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState<Theme>(initial);
  return <AppearanceSettingsScreen theme={theme} onThemeChange={setTheme} />;
}

const meta = {
  title: 'Screens/Settings/Appearance',
  component: AppearanceSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: { theme: 'system', onThemeChange: logAction('onThemeChange') },
  render: (args) => <Live initial={args.theme} />,
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof AppearanceSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Dark: Story = { args: { theme: 'dark' } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

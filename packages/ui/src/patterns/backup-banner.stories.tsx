import { AppFrame } from '../storybook/app-frame';
import type { Meta, StoryObj } from '../storybook/csf';
import { BackupBanner } from './backup-banner';

const meta = {
  title: 'Patterns/BackupBanner',
  component: BackupBanner,
  parameters: { layout: 'fullscreen' },
  args: { evaluation: { level: 'warning', reasons: ['backup_overdue'] } },
} satisfies Meta<typeof BackupBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Attention: Story = { name: 'Warning' };

export const Invalid: Story = {
  args: { evaluation: { level: 'error', reasons: ['last_backup_failed', 'service_stopped'] } },
};

export const WithSeveralWarnings: Story = {
  name: 'With several notices',
  args: { evaluation: { level: 'warning', reasons: ['service_stopped', 'no_backup_yet', 'no_restore_drill_yet'] } },
};

export const WithAgentSession: Story = {
  name: 'With the session banner',
  parameters: { layout: 'fullscreen' },
  render: (args) => (
    <AppFrame section="my-work" banner backupBanner={args.evaluation}>
      <p className="p-6 text-sm text-muted-foreground">The two banners are stacked below the top bar.</p>
    </AppFrame>
  ),
};

import { chatUsage, chatUsageEmpty, chatUsageTwoProviders } from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatUsagePopover } from './chat-usage';

const meta = {
  title: 'Domain/ChatUsage',
  component: ChatUsagePopover,
  args: {
    usage: chatUsage,
    onOpen: logAction('onOpen'),
    defaultOpen: true,
  },
  decorators: [
    (Story) => (
      <div className="flex min-h-64 max-w-chat justify-end">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatUsagePopover>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneModel: Story = { name: 'One model' };

export const TwoProviders: Story = { name: 'Two providers', args: { usage: chatUsageTwoProviders } };

export const NoAnswer: Story = { name: 'No answer', args: { usage: chatUsageEmpty } };

export const Loading: Story = { args: { usage: null, loading: true } };

export const WithError: Story = { name: 'With error', args: { usage: null, error: true } };

export const Closed: Story = { args: { defaultOpen: false } };

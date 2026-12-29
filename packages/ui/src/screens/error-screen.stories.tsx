import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ErrorScreen } from './error-screen';

const meta = {
  title: 'Screens/Unexpected error',
  component: ErrorScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    onRetry: logAction('onRetry'),
    details: "TypeError: Cannot read properties of undefined (reading 'statuses')",
    traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  },
} satisfies Meta<typeof ErrorScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const NoDetails: Story = { name: 'No details', args: { details: null, traceId: null } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

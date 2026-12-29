import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import type { Meta, StoryObj } from '../storybook/csf';
import { NotFoundScreen } from './not-found-screen';

const meta = {
  title: 'Screens/Page not found',
  component: NotFoundScreen,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <AppFrame section={null}>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof NotFoundScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const UnknownRef: Story = { name: 'Nonexistent ref', args: { missingRef: 'TASK-999' } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

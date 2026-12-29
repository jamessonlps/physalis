import type { Meta, StoryObj } from '../storybook/csf';
import { SearchLayerMark } from './search-layer-mark';

const meta = {
  title: 'Domain/SearchLayerMark',
  component: SearchLayerMark,
} satisfies Meta<typeof SearchLayerMark>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

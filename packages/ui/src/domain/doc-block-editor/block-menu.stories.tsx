import { MOBILE_GLOBALS } from '../../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../../storybook/csf';
import { BlockMenu } from './block-menu';

const meta = {
  title: 'Domain/Block menu',
  parameters: { layout: 'padded' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function around(query: string): Pick<Story, 'render'> {
  return {
    render: () => (
      <div className="min-h-112 max-w-doc">
        <p className="px-1 py-2 text-base">
          The acceptance criteria are at the end of the doc.
          <br />
          <span className="text-muted-foreground">/{query}</span>
        </p>
        <BlockMenu anchor={{ x: 32, y: 84 }} defaultQuery={query} onSelect={logAction('onSelect')} onCancel={logAction('onCancel')} />
      </div>
    ),
  };
}

export const Open: Story = { ...around('') };

export const Filtered: Story = { ...around('lis') };

export const NoResult: Story = {
  name: 'No result',
  ...around('xyz'),
};

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  ...around(''),
};

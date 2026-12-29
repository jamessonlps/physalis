import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { HelpCode, HelpCommand, HelpItem, HelpList, HelpSection, HelpSheet, HelpStep, HelpSteps } from './help-sheet';

const meta = {
  title: 'Patterns/HelpSheet',
  component: HelpSheet,
  parameters: { layout: 'padded' },
  args: {
    title: 'How it works: Connections',
    summary: 'A connection lets an AI assistant on your computer read your Physalis and, when you authorize it, write in it.',
    onOpenChange: logAction('onOpenChange'),
    children: (
      <>
        <HelpSection title="What it is">
          <p>MCP is the door through which an AI assistant running on your computer reads and writes in your Physalis.</p>
          <p>If you don't use one of these assistants, you can ignore this page.</p>
        </HelpSection>
        <HelpSection title="What a connection lets it do">
          <HelpList>
            <HelpItem>Read tasks, docs, and lists, except those in spaces marked as Local only.</HelpItem>
            <HelpItem>Write only with the connection's permissions and only in the places you chose.</HelpItem>
          </HelpList>
        </HelpSection>
        <HelpSection title="Step by step">
          <HelpSteps>
            <HelpStep>
              <span>Click Create connection and give it a name.</span>
            </HelpStep>
            <HelpStep>
              <span>Paste the command in the terminal and press Enter:</span>
              <HelpCommand
                command={'claude mcp add --transport http physalis http://127.0.0.1:8080/mcp --header "Authorization: Bearer <your token>"'}
                onCopy={logAction('onCopy')}
              />
            </HelpStep>
          </HelpSteps>
        </HelpSection>
        <HelpSection title="Other assistants">
          <p>
            Send the header <HelpCode>Authorization: Bearer &lt;your token&gt;</HelpCode>.
          </p>
        </HelpSection>
      </>
    ),
  },
} satisfies Meta<typeof HelpSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { open: true } };

export const OpenOnMobile: Story = { name: 'Open on mobile', globals: MOBILE_GLOBALS, args: { open: true } };

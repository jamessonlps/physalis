import { localAuthorizeRequest, remoteAuthorizeRequest, sampleSpaces } from '#fixtures/tasks';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AuthorizeAppScreen } from './authorize-app-screen';

const meta = {
  title: 'Screens/Authorize app',
  component: AuthorizeAppScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    request: remoteAuthorizeRequest,
    spaces: sampleSpaces,
    onApprove: logAction('onApprove'),
    onDeny: logAction('onDeny'),
  },
} satisfies Meta<typeof AuthorizeAppScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const AppLocal: Story = { name: 'App local', args: { request: localAuthorizeRequest } };

export const RequestExpired: Story = { name: 'Expired request', args: { state: 'error', request: null, error: 'request-expired' } };

export const UnknownApp: Story = { name: 'Unknown app', args: { state: 'error', request: null, error: 'invalid-client' } };

export const Uploading: Story = { args: { request: localAuthorizeRequest, submitting: 'approve' } };

export const AuthorizeFailed: Story = { name: 'Error authorizing', args: { request: localAuthorizeRequest, submitError: "The server didn't respond. Try again." } };

export const Authorized: Story = { args: { state: 'done', request: null, decision: 'approved' } };

export const Loading: Story = { args: { state: 'loading', request: null } };

export const Mobile: Story = { args: { request: localAuthorizeRequest }, globals: MOBILE_GLOBALS, tags: ['mobile'] };

import { m } from '@physalis/i18n';

import { RichMessage } from '#components/rich-message';
import type { CopyKind } from '#lib/domain';
import { HelpCode, HelpCommand, HelpItem, HelpLink, HelpList, HelpSection, HelpSheet, HelpStep, HelpSteps } from '#patterns/help-sheet';

export function ConnectionHelp({
  serverUrl,
  open,
  onOpenChange,
  onCopy,
}: {
  serverUrl: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCopy: (text: string, what: CopyKind) => void;
}) {
  const headerExample = `Authorization: Bearer ${m.connections.helpTokenPlaceholder}`;
  return (
    <HelpSheet
      title={m.connections.helpTitle}
      summary={m.connections.helpSummary}
      label={m.common.howItWorks}
      open={open}
      onOpenChange={onOpenChange}
    >
      <HelpSection title={m.connections.helpWhatTitle}>
        <p>{m.connections.helpWhat}</p>
      </HelpSection>

      <HelpSection title={m.connections.permissions}>
        <HelpList>
          <HelpItem>{m.connections.helpReading}</HelpItem>
          <HelpItem>{m.connections.helpScopes}</HelpItem>
          <HelpItem>
            <RichMessage
              text={m.connections.helpPlans}
              marks={{ approvals: (children) => <HelpLink to={{ kind: 'approvals' }}>{children}</HelpLink> }}
            />
          </HelpItem>
          <HelpItem>{m.connections.helpPermanent}</HelpItem>
        </HelpList>
      </HelpSection>

      <HelpSection title={m.connections.places}>
        <p>{m.connections.helpPlaces}</p>
      </HelpSection>

      <HelpSection title={m.connections.validity}>
        <p>{m.connections.helpValidity}</p>
      </HelpSection>

      <HelpSection title={m.connections.helpPeriodsTitle}>
        <p>{m.connections.helpPeriods}</p>
      </HelpSection>

      <HelpSection title={m.connections.helpWaysTitle}>
        <HelpList>
          <HelpItem>{m.connections.helpBrowser}</HelpItem>
          <HelpItem>{m.connections.helpToken}</HelpItem>
        </HelpList>
      </HelpSection>

      <HelpSection title={m.connections.helpOauthTitle}>
        <HelpSteps>
          <HelpStep>
            <span>{m.connections.helpOauthAdd}</span>
            <HelpCommand
              command={`claude mcp add --scope user --transport http physalis ${serverUrl}`}
              onCopy={(text) => {
                onCopy(text, 'command');
              }}
              label={m.common.copy}
            />
          </HelpStep>
          <HelpStep>
            <span>{m.connections.helpOauthAuthenticate}</span>
          </HelpStep>
          <HelpStep>
            <span>{m.connections.helpOauthDecide}</span>
          </HelpStep>
        </HelpSteps>
      </HelpSection>

      <HelpSection title={m.connections.helpTokenStepsTitle}>
        <HelpSteps>
          <HelpStep>
            <span>{m.connections.helpStepCreate}</span>
          </HelpStep>
          <HelpStep>
            <span>{m.connections.helpStepCopy}</span>
            <HelpCommand
              command={`claude mcp add --scope user --transport http physalis ${serverUrl} --header "Authorization: Bearer ${m.connections.helpTokenPlaceholder}"`}
              onCopy={(text) => {
                onCopy(text, 'command');
              }}
              label={m.common.copy}
            />
          </HelpStep>
          <HelpStep>
            <span>{m.connections.helpStepPaste}</span>
          </HelpStep>
          <HelpStep>
            <span>{m.connections.helpStepCheck}</span>
            <HelpCommand
              command="claude mcp list"
              onCopy={(text) => {
                onCopy(text, 'command');
              }}
              label={m.common.copy}
            />
          </HelpStep>
        </HelpSteps>
      </HelpSection>

      <HelpSection title={m.connections.helpOthersTitle}>
        <p>
          <RichMessage
            text={m.connections.helpOthers}
            marks={{
              url: () => <HelpCode>{serverUrl}</HelpCode>,
              header: () => <HelpCode>{headerExample}</HelpCode>,
            }}
          />
        </p>
      </HelpSection>

      <HelpSection title={m.connections.helpCareTitle}>
        <HelpList>
          <HelpItem>{m.connections.helpCareToken}</HelpItem>
          <HelpItem>{m.connections.helpCareAuthorize}</HelpItem>
          <HelpItem>{m.connections.helpCareRevoke}</HelpItem>
          <HelpItem>{m.connections.helpCareAddress}</HelpItem>
        </HelpList>
      </HelpSection>
    </HelpSheet>
  );
}

import { m } from '@physalis/i18n';
import type { ReactNode } from 'react';

import { RichMessage } from '#components/rich-message';
import { HelpItem, HelpList, HelpSection, HelpSheet, HelpStep, HelpSteps } from '#patterns/help-sheet';

const LABEL_MARK = { label: (children: ReactNode) => <span className="font-semibold">{children}</span> };

export function AiHelpSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <HelpSheet title={m.aiSettings.helpTitle} summary={m.aiSettings.helpSummary} open={open} onOpenChange={onOpenChange}>
      <HelpSection title={m.aiSettings.helpGetKeyTitle}>
        <HelpList>
          <HelpItem>
            <RichMessage text={m.aiSettings.helpClaude} marks={LABEL_MARK} />
          </HelpItem>
          <HelpItem>
            <RichMessage text={m.aiSettings.helpOpenAI} marks={LABEL_MARK} />
          </HelpItem>
          <HelpItem>
            <RichMessage text={m.aiSettings.helpGemini} marks={LABEL_MARK} />
          </HelpItem>
          <HelpItem>
            <RichMessage text={m.aiSettings.helpOllama} marks={LABEL_MARK} />
          </HelpItem>
        </HelpList>
      </HelpSection>

      <HelpSection title={m.aiSettings.helpStepsTitle}>
        <HelpSteps>
          <HelpStep>
            <span>{m.aiSettings.helpStep1}</span>
          </HelpStep>
          <HelpStep>
            <span>{m.aiSettings.helpStep2}</span>
          </HelpStep>
          <HelpStep>
            <span>{m.aiSettings.helpStep3}</span>
          </HelpStep>
        </HelpSteps>
      </HelpSection>

      <HelpSection title={m.aiSettings.helpCostTitle}>
        <p>{m.aiSettings.helpCostText}</p>
      </HelpSection>

      <HelpSection title={m.aiSettings.helpStoredTitle}>
        <p>{m.aiSettings.helpStoredText}</p>
      </HelpSection>

      <HelpSection title={m.aiSettings.helpLocalTitle}>
        <p>{m.aiSettings.helpLocalText}</p>
      </HelpSection>

      <HelpSection title={m.aiSettings.helpBrainTitle}>
        <p>{m.aiSettings.helpBrainText1}</p>
        <p>{m.aiSettings.helpBrainText2}</p>
      </HelpSection>
    </HelpSheet>
  );
}

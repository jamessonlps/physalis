import { m } from '@physalis/i18n';
import type { ReactNode } from 'react';

import { RichMessage } from '#components/rich-message';
import { Switch } from '#components/switch';
import type { AiSpacePolicyItem } from '#lib/ai-settings';

export function PolicyRow({
  space,
  saving,
  error,
  onToggle,
}: {
  space: AiSpacePolicyItem;
  saving: boolean;
  error: string | undefined;
  onToggle: (localOnly: boolean) => void;
}) {
  const id = `ai-local-only-${space.spaceId}`;
  const marks = {
    muted: (children: ReactNode) => <span className="font-normal text-muted-foreground">{children}</span>,
    space: () => space.name,
  };
  return (
    <li data-slot="ai-space-policy" data-space={space.spaceId} className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <Switch id={id} checked={space.localOnly} disabled={saving} aria-busy={saving} onCheckedChange={onToggle} />
        <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-sm">
          <span className="font-semibold text-foreground">
            <RichMessage text={m.aiSettings.localOnlyRow} marks={marks} />
          </span>
          <span className="text-xs text-muted-foreground">{space.localOnly ? m.aiSettings.localOnlyOn : m.aiSettings.localOnlyOff}</span>
        </label>
        {saving ? <span className="shrink-0 text-xs text-muted-foreground">{m.aiSettings.saving}</span> : null}
      </div>
      {error === undefined ? null : (
        <p role="alert" className="pl-12 text-xs font-semibold text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

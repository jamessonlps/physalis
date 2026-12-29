import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CircleAlertIcon, CircleCheckIcon } from 'lucide-react';

import type { AiProviderItem } from '#lib/ai-settings';

export function Availability({ provider }: { provider: AiProviderItem }) {
  const available = provider.unavailable === null;
  const Icon = available ? CircleCheckIcon : CircleAlertIcon;
  return (
    <p data-slot="ai-availability" data-available={available} className={cn('flex items-start gap-1.5 text-sm', available ? 'text-foreground' : 'text-destructive')}>
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', available ? 'text-success' : 'text-destructive')} />
      <span className="font-semibold">{available ? m.aiSettings.availableNow : provider.unavailable}</span>
    </p>
  );
}

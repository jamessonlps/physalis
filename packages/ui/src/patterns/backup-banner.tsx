import { m } from '@physalis/i18n';
import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { AppLink } from '#components/link';
import { BACKUP_REASON_TEXT, mainBackupReason, type BackupOverview } from '#lib/backup';
import { focusRing } from '#lib/styles';

import { Callout } from './callout';

interface BackupBannerProps extends Omit<ComponentProps<'section'>, 'children'> {
  evaluation: BackupOverview['evaluation'];
}

function BackupBanner({ evaluation, className, ...props }: BackupBannerProps) {
  const main = mainBackupReason(evaluation.reasons);
  if (evaluation.level === 'ok' || main === null) return null;
  return (
    <section
      data-slot="backup-banner"
      data-level={evaluation.level}
      aria-label={m.backup.bannerLabel}
      className={cn('border-b border-border bg-background px-4 py-2', className)}
      {...props}
    >
      <Callout tone={evaluation.level === 'error' ? 'error' : 'warning'} title={evaluation.level === 'error' ? m.backup.bannerTitleError : m.backup.bannerTitleWarning}>
        {m.backup.bannerText({ reason: BACKUP_REASON_TEXT[main.reason], others: main.others })}{' '}
        <AppLink
          to={{ kind: 'settings', section: 'backup' }}
          className={cn('rounded-xs font-semibold text-primary underline underline-offset-4 hover:no-underline', focusRing)}
        >
          {m.backup.bannerLink}
        </AppLink>
      </Callout>
    </section>
  );
}

export { BackupBanner, type BackupBannerProps };

import { BackupBanner } from '@physalis/ui';

import { useBackup } from '../data/hooks';

export function BackupBannerContainer() {
  const backup = useBackup();
  if (backup.status !== 'success') return null;
  return <BackupBanner evaluation={backup.data.evaluation} />;
}

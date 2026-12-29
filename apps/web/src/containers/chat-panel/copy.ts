import { m } from '@physalis/i18n';
import { toast } from '@physalis/ui';

export function copy(text: string, message: string) {
  void navigator.clipboard.writeText(text).then(
    () => {
      toast(message);
    },
    () => {
      toast.error(m.common.copyFailedTitle, { description: m.common.copyFailedDescription });
    },
  );
}

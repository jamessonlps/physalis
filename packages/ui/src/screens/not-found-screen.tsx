import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { EmptyState } from '#domain/empty-state';
import { RefChip } from '#domain/ref-chip';
import { Page } from '#patterns/page';

export interface NotFoundScreenProps {
  /** Task ref requested at an address that does not exist, such as TASK-999. */
  missingRef?: string | null;
}

export function NotFoundScreen({ missingRef = null }: NotFoundScreenProps) {
  if (missingRef) {
    return (
      <Page>
        <EmptyState
          kind="no-results"
          title={m.shell.taskNotFoundTitle}
          description={<RichMessage text={m.shell.taskNotFoundDescription} marks={{ ref: () => <RefChip code={missingRef} /> }} />}
          action={
            <>
              <Button asChild variant="outline">
                <AppLink to={{ kind: 'search', query: missingRef }}>{m.shell.searchRef({ ref: missingRef })}</AppLink>
              </Button>
              <Button asChild variant="ghost">
                <AppLink to={{ kind: 'my-work' }}>{m.common.goToMyWork}</AppLink>
              </Button>
            </>
          }
        />
      </Page>
    );
  }

  return (
    <Page>
      <EmptyState
        kind="no-results"
        title={m.shell.pageNotFoundTitle}
        description={m.shell.pageNotFoundDescription}
        action={
          <Button asChild variant="outline">
            <AppLink to={{ kind: 'my-work' }}>{m.common.goToMyWork}</AppLink>
          </Button>
        }
      />
    </Page>
  );
}

import type { DataHooks } from '../hook-types';

export const accountHooks: Pick<DataHooks, 'useFirstAccessOpen' | 'useGoogleSignInEnabled'> = {
  useFirstAccessOpen: () => true,
  useGoogleSignInEnabled: () => false,
};

import { AppStateScreen } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/state/session-expired')({ component: () => <AppStateScreen kind="session-expired" /> });

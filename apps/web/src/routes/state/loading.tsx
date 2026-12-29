import { AppStateScreen } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/state/loading')({ component: () => <AppStateScreen kind="initial-loading" /> });

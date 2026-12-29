import { AppearanceSettingsScreen, useTheme } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/_app/settings/appearance')({ component: AppearanceRoute });

function AppearanceRoute() {
  const { theme, setTheme } = useTheme();
  return <AppearanceSettingsScreen theme={theme} onThemeChange={setTheme} />;
}

import { m } from '@physalis/i18n';
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';

import { RadioCard, RadioGroup } from '#components/radio-group';
import type { Theme } from '#components/theme-provider';
import { SettingsLayout } from '#patterns/settings-layout';

export interface AppearanceSettingsScreenProps {
  /** Current choice: light, dark or the same as the system. */
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
}

const OPTIONS: { value: Theme; title: string; description: string; icon: typeof SunIcon }[] = [
  { value: 'light', title: m.account.themeLight, description: m.account.themeLightHelp, icon: SunIcon },
  { value: 'dark', title: m.account.themeDark, description: m.account.themeDarkHelp, icon: MoonIcon },
  {
    value: 'system',
    title: m.account.themeSystem,
    description: m.account.themeSystemHelp,
    icon: MonitorIcon,
  },
];

function isTheme(value: string): value is Theme {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function AppearanceSettingsScreen({ theme, onThemeChange }: AppearanceSettingsScreenProps) {
  return (
    <SettingsLayout section="appearance" description={m.account.appearanceDescription}>
      <section aria-labelledby="appearance-theme" className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="appearance-theme" className="text-lg font-bold text-foreground">
            {m.account.themeTitle}
          </h2>
          <p className="text-sm text-muted-foreground">{m.account.themeNote}</p>
        </div>
        <RadioGroup
          aria-labelledby="appearance-theme"
          value={theme}
          onValueChange={(value) => {
            if (isTheme(value)) onThemeChange(value);
          }}
          className="sm:grid-cols-3"
        >
          {OPTIONS.map(({ value, title, description, icon: Icon }) => (
            <RadioCard key={value} value={value} title={title} description={description} icon={<Icon className="size-4" />} />
          ))}
        </RadioGroup>
      </section>
    </SettingsLayout>
  );
}

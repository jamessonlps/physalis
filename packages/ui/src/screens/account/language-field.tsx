import { LOCALE_IDS, LOCALES, m, type Locale } from '@physalis/i18n';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { FormField } from '#patterns/form-field';

export type { Locale };

export function LanguageField({ value, onChange }: { value: Locale; onChange: (locale: Locale) => void }) {
  return (
    <FormField label={m.account.language}>
      <Select
        value={value}
        onValueChange={(next) => {
          const chosen = LOCALE_IDS.find((id) => id === next);
          if (chosen) onChange(chosen);
        }}
      >
        <SelectTrigger className="w-full" aria-label={m.account.language}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {LOCALE_IDS.map((id) => (
            <SelectItem key={id} value={id} lang={id}>
              {LOCALES[id].name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

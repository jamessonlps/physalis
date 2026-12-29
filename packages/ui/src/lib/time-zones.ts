import { m } from '@physalis/i18n';

export interface TimeZoneOption {
  value: string;
  label: string;
}

export const TIME_ZONES: readonly TimeZoneOption[] = [
  { value: 'America/Sao_Paulo', label: m.account.tzBrasilia },
  { value: 'America/Manaus', label: m.account.tzAmazonas },
  { value: 'America/Cuiaba', label: m.account.tzMatoGrosso },
  { value: 'America/Rio_Branco', label: m.account.tzAcre },
  { value: 'America/Noronha', label: m.account.tzNoronha },
  { value: 'Europe/Lisbon', label: m.account.tzLisbon },
];

export function timeZoneOptions(current: string): readonly TimeZoneOption[] {
  if (current === '' || TIME_ZONES.some((zone) => zone.value === current)) return TIME_ZONES;
  return [{ value: current, label: current.replaceAll('_', ' ') }, ...TIME_ZONES];
}

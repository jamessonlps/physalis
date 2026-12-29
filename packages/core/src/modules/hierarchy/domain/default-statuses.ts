import { STATUS_TEMPLATES_BY_LOCALE, type CategoryColor, type Locale, type StatusGroup } from '@physalis/contracts';
import { positionAfter } from '../../../shared/domain/index.ts';

export interface DefaultStatus {
  readonly name: string;
  readonly group: StatusGroup;
  readonly color: CategoryColor;
  readonly position: string;
}

export function defaultStatuses(locale: Locale): DefaultStatus[] {
  const [template] = STATUS_TEMPLATES_BY_LOCALE[locale];
  let previous: string | null = null;
  return template.statuses.map(({ name, color, group }) => {
    previous = positionAfter(previous);
    return { name, color, group, position: previous };
  });
}

export const DEFAULT_STATUSES: readonly DefaultStatus[] = defaultStatuses('en');

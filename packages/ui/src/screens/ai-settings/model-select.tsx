import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '#components/select';
import { aiModelChoiceGroups, aiModelSourceText, type AiModelSlotItem, type AiProviderItem } from '#lib/ai-settings';
import { FormField } from '#patterns/form-field';

export function ModelSelect({
  label,
  slot,
  providers,
  value,
  disabled,
  onChange,
}: {
  label: string;
  slot: AiModelSlotItem;
  providers: AiProviderItem[];
  value: string;
  disabled: boolean;
  onChange: (key: string) => void;
}) {
  const groups = aiModelChoiceGroups(slot, providers);
  return (
    <FormField label={label} help={aiModelSourceText(slot)}>
      <Select value={value} disabled={disabled} onValueChange={onChange}>
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {groups.map((group) => (
            <SelectGroup key={group.providerName ?? 'default'}>
              {group.providerName === null ? null : <SelectLabel>{group.providerName}</SelectLabel>}
              {group.choices.map((choice) => (
                <SelectItem key={choice.key} value={choice.key} disabled={!choice.available}>
                  {choice.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

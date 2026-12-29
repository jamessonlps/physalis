import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronDownIcon, CpuIcon } from 'lucide-react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { findChatModel, type ChatProvider, type ChatSelection } from '#lib/chat';

const SEPARATOR = '/';

function encode(selection: ChatSelection): string {
  return `${selection.providerId}${SEPARATOR}${selection.modelId}`;
}

interface ModelPickerProps {
  providers: ChatProvider[];
  value: ChatSelection;
  onChange: (selection: ChatSelection) => void;
  disabled?: boolean;
  /** Menu open on mount (for stories). */
  defaultOpen?: boolean;
  className?: string;
}

function ModelPicker({ providers, value, onChange, disabled = false, defaultOpen = false, className }: ModelPickerProps) {
  const current = findChatModel(providers, value);

  return (
    <DropdownMenu modal={false} defaultOpen={defaultOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-label={current ? m.chat.modelLabel({ model: current.model.name, provider: current.provider.name }) : m.chat.chooseModel}
              className={cn('max-w-full min-w-0 text-muted-foreground hover:text-foreground', className)}
            >
              <CpuIcon aria-hidden />
              <span className="min-w-0 truncate">{current ? current.model.name : m.chat.chooseModel}</span>
              <ChevronDownIcon aria-hidden className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{current ? m.chat.providerLabel({ provider: current.provider.name }) : m.chat.chooseProviderAndModel}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" side="top" className="w-72">
        <DropdownMenuRadioGroup
          value={encode(value)}
          onValueChange={(next) => {
            for (const provider of providers) {
              for (const model of provider.models) {
                const selection = { providerId: provider.id, modelId: model.id };
                if (encode(selection) === next) onChange(selection);
              }
            }
          }}
        >
          {providers.map((provider, index) => (
            <div key={provider.id}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel className="flex items-center gap-1.5">
                {provider.name}
                {provider.kind === 'local' ? (
                  <span className="rounded-xs bg-secondary px-1 text-2xs font-semibold text-secondary-foreground">{m.chat.localProvider}</span>
                ) : null}
              </DropdownMenuLabel>
              {provider.unavailable ? (
                <p className="px-2 pb-1 text-xs text-pretty text-muted-foreground">{provider.unavailable}</p>
              ) : null}
              {provider.models.map((model) => (
                <DropdownMenuRadioItem
                  key={model.id}
                  value={encode({ providerId: provider.id, modelId: model.id })}
                  disabled={provider.unavailable !== undefined}
                  className="items-start"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold">{model.name}</span>
                    {model.description ? <span className="text-xs text-pretty text-muted-foreground">{model.description}</span> : null}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </div>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { ModelPicker, type ModelPickerProps };

import { m } from '@physalis/i18n';
import { AppWindowIcon, FlaskConicalIcon, RotateCcwIcon } from 'lucide-react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';

export interface PrototypeSimulation {
  slow: boolean;
  degradedSearch: boolean;
  listError: boolean;
  loadMoreError: boolean;
  uploadFails: boolean;
  aiError: boolean;
  agentEditsDocs: boolean;
}

export type PrototypeScreen = 'sign-in' | 'onboarding' | 'initial-loading' | 'server-unavailable' | 'session-expired' | 'crash';

const SCREEN_LABEL: Record<PrototypeScreen, string> = {
  'sign-in': m.shell.screenSignIn,
  onboarding: m.shell.screenOnboarding,
  'initial-loading': m.shell.screenLoading,
  'server-unavailable': m.shell.screenServerDown,
  'session-expired': m.shell.screenSessionExpired,
  crash: m.shell.screenCrash,
};

const SCREENS: readonly PrototypeScreen[] = ['sign-in', 'onboarding', 'initial-loading', 'server-unavailable', 'session-expired', 'crash'];

interface SimulationMenuProps {
  value: PrototypeSimulation;
  onChange: (patch: Partial<PrototypeSimulation>) => void;
  onReset: () => void;
  onOpenScreen?: (screen: PrototypeScreen) => void;
}

function SimulationMenu({ value, onChange, onReset, onOpenScreen }: SimulationMenuProps) {
  const active = [
    value.slow,
    value.degradedSearch,
    value.listError,
    value.loadMoreError,
    value.uploadFails,
    value.aiError,
    value.agentEditsDocs,
  ].filter(Boolean).length;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant={active > 0 ? 'secondary' : 'ghost'} size="sm" aria-label={m.shell.simulateStates}>
          <FlaskConicalIcon />
          <span className="hidden sm:inline">{m.shell.simulate}</span>
          {active > 0 ? <span className="text-primary tabular-nums">{active}</span> : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>{m.shell.simulationTitle}</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={value.slow}
          onCheckedChange={(checked) => {
            onChange({ slow: checked });
          }}
        >
          {m.shell.simulateSlow}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={value.degradedSearch}
          onCheckedChange={(checked) => {
            onChange({ degradedSearch: checked });
          }}
        >
          {m.shell.simulateDegradedSearch}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={value.listError}
          onCheckedChange={(checked) => {
            onChange({ listError: checked });
          }}
        >
          {m.shell.simulateListError}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={value.loadMoreError}
          onCheckedChange={(checked) => {
            onChange({ loadMoreError: checked });
          }}
        >
          {m.shell.simulateMoreError}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={value.uploadFails}
          onCheckedChange={(checked) => {
            onChange({ uploadFails: checked });
          }}
        >
          {m.shell.simulateUploadFails}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={value.aiError}
          onCheckedChange={(checked) => {
            onChange({ aiError: checked });
          }}
        >
          {m.shell.simulateAiError}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={value.agentEditsDocs}
          onCheckedChange={(checked) => {
            onChange({ agentEditsDocs: checked });
          }}
        >
          {m.shell.simulateAgentEdits}
        </DropdownMenuCheckboxItem>
        {onOpenScreen ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{m.shell.screensOutsideFlow}</DropdownMenuLabel>
            {SCREENS.map((screen) => (
              <DropdownMenuItem
                key={screen}
                onSelect={() => {
                  onOpenScreen(screen);
                }}
              >
                <AppWindowIcon />
                {SCREEN_LABEL[screen]}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onReset}>
          <RotateCcwIcon />
          {m.shell.restoreData}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { SimulationMenu, type SimulationMenuProps };

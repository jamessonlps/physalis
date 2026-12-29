import { m } from '@physalis/i18n';
import { PlusIcon, XIcon } from 'lucide-react';
import { useId } from 'react';

import { Button } from '#components/button';
import { RadioCard, RadioGroup } from '#components/radio-group';
import type { HierarchyTarget, SessionTargetPath, SpaceNode } from '#lib/domain';
import { addTarget } from '#lib/session-targets';

import { HierarchyPicker, PathText } from './hierarchy-picker';

const PLACES = 'places';
const WORKSPACE = 'workspace';

interface SessionTargetsFieldProps {
  spaces: SpaceNode[];
  value: SessionTargetPath[];
  onChange: (value: SessionTargetPath[]) => void;
  wholeWorkspace: boolean;
  onWholeWorkspaceChange: (wholeWorkspace: boolean) => void;
  error?: string | undefined;
  label: string;
}

function SessionTargetsField({
  spaces,
  value,
  onChange,
  wholeWorkspace,
  onWholeWorkspaceChange,
  error,
  label,
}: SessionTargetsFieldProps) {
  const id = useId();
  const included = value.flatMap((destination): HierarchyTarget[] => (destination.target.kind === 'workspace' ? [] : [destination.target]));
  const errorId = `${id}-error`;

  return (
    <div className="flex flex-col gap-3" role="group" aria-label={label} aria-describedby={error ? errorId : undefined}>
      <RadioGroup
        aria-label={label}
        value={wholeWorkspace ? WORKSPACE : PLACES}
        onValueChange={(next) => {
          onWholeWorkspaceChange(next === WORKSPACE);
        }}
        className="grid-cols-1 sm:grid-cols-2"
      >
        <RadioCard value={PLACES} title={m.connections.chosenPlaces} description={m.connections.chosenPlacesHelp} className="p-2.5" />
        <RadioCard value={WORKSPACE} title={m.connections.wholeWorkspace} description={m.connections.wholeWorkspaceHelp} className="p-2.5" />
      </RadioGroup>

      {wholeWorkspace ? null : (
        <div className="flex flex-col gap-2">
          {value.length > 0 ? (
            <ul aria-label={m.connections.places} className="flex flex-col border-t border-border">
              {value.map((destination) => (
                <li key={destinationKey(destination)} className="flex min-h-9 items-center gap-2 border-b border-border py-1.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <DestinationText destination={destination} />
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={m.connections.removePlace({ path: destination.path.map((segment) => segment.name).join(' › ') })}
                    onClick={() => {
                      onChange(value.filter((other) => other !== destination));
                    }}
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <HierarchyPicker
            label={m.connections.addPlace}
            spaces={spaces}
            value={null}
            included={included}
            onChange={(target, path) => {
              onChange(addTarget(value, { target, path }));
            }}
          >
            <Button type="button" variant="outline" size="sm" className="self-start">
              <PlusIcon />
              {m.connections.addPlace}
            </Button>
          </HierarchyPicker>
        </div>
      )}

      {error ? (
        <p id={errorId} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function destinationKey({ target }: SessionTargetPath): string {
  return target.kind === 'workspace' ? WORKSPACE : `${target.kind}:${target.id}`;
}

function DestinationText({ destination }: { destination: SessionTargetPath }) {
  if (destination.target.kind === 'workspace' || destination.path.length === 0) {
    return <span className="font-semibold text-foreground">{destination.target.kind === 'workspace' ? m.connections.wholeWorkspace : m.connections.placeGone}</span>;
  }
  return <PathText path={destination.path} />;
}

export { SessionTargetsField, type SessionTargetsFieldProps };

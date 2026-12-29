import { m } from '@physalis/i18n';
import { TriangleAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '#components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/dialog';
import { Label } from '#components/label';
import type { HierarchyMoveRequest, HierarchyTarget, SpaceNode } from '#lib/domain';
import { endOfGroup, localOnlyPolicyOf, moveDecision, moveTargetRefusal, policyConfirmation, type LocalOnlyPolicy, type MoveSubject } from '#lib/hierarchy-move';

import { HierarchyPicker } from './hierarchy-picker';

export interface MoveStructureSubject extends MoveSubject {
  kind: 'folder' | 'list' | 'doc';
  name: string;
}

const TITLE: Record<MoveStructureSubject['kind'], (p: { name: string }) => string> = {
  folder: m.shell.moveFolderTitle,
  list: m.shell.moveListTitle,
  doc: m.shell.moveDocTitle,
};

const SELECTABLE: Record<MoveStructureSubject['kind'], readonly HierarchyTarget['kind'][]> = {
  folder: ['space', 'folder'],
  list: ['space', 'folder'],
  doc: ['space', 'folder', 'list'],
};

interface MoveStructureDialogProps {
  /** null closes the dialog. */
  subject: MoveStructureSubject | null;
  spaces: SpaceNode[];
  /**
   * The "Local only" spaces: a destination across policies shows the warning, and moving confirms it. Null while the policies are
   * loading: the places in other spaces stay disabled with the reason.
   */
  localOnlySpaceIds?: readonly string[] | null;
  /** The read of the policies failed: the places in other spaces stay disabled, and an error strip offers "Try again". */
  localOnlyFailed?: boolean;
  /** Reads the policies again. */
  onRetryLocalOnly?: () => void;
  onOpenChange: (open: boolean) => void;
  /** The move, to the end of the chosen place, with the policy change already confirmed when there is one. */
  onSubmit: (request: HierarchyMoveRequest) => void;
  /** Destination chosen on mount (for stories). */
  defaultTarget?: HierarchyTarget;
}

function MoveForm({
  subject,
  spaces,
  localOnly,
  onRetryLocalOnly,
  defaultTarget,
  onCancel,
  onSubmit,
}: {
  subject: MoveStructureSubject;
  spaces: SpaceNode[];
  localOnly: LocalOnlyPolicy;
  onRetryLocalOnly: (() => void) | undefined;
  defaultTarget: HierarchyTarget | undefined;
  onCancel: () => void;
  onSubmit: (request: HierarchyMoveRequest) => void;
}) {
  const [target, setTarget] = useState<HierarchyTarget | null>(defaultTarget ?? null);
  const fieldId = useId();
  const warningId = useId();
  const decision = target === null ? null : moveDecision(spaces, subject, endOfGroup(spaces, subject, target), localOnly);
  const warning = decision?.kind === 'confirm' ? policyConfirmation(decision.change) : null;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (decision?.kind === 'send' || decision?.kind === 'confirm') onSubmit(decision.request);
      }}
    >
      {localOnly === 'failed' ? (
        <div role="alert" data-slot="move-policy-failed" className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          <div className="flex gap-2">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <p>{m.shell.movePolicyFailed}</p>
          </div>
          {onRetryLocalOnly ? (
            <div>
              <Button type="button" size="sm" variant="outline" onClick={onRetryLocalOnly}>
                {m.common.tryAgain}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <Label htmlFor={fieldId}>{m.shell.destination}</Label>
        <HierarchyPicker
          id={fieldId}
          spaces={spaces}
          value={target}
          onChange={setTarget}
          selectable={SELECTABLE[subject.kind]}
          disabledReason={(candidate) => moveTargetRefusal(spaces, subject, candidate, localOnly)}
          label={m.shell.destination}
          placeholder={m.shell.pickDestination}
          {...(warning === null ? {} : { 'aria-describedby': warningId })}
        />
      </div>
      {warning === null ? null : (
        <div id={warningId} role="note" className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <p className="font-semibold">{warning.title}</p>
            <p>{warning.description}</p>
          </div>
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" disabled={decision === null || decision.kind === 'refused'}>
          {warning === null ? m.shell.move : warning.confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

function MoveStructureDialog({ subject, spaces, localOnlySpaceIds = [], localOnlyFailed = false, onRetryLocalOnly, onOpenChange, onSubmit, defaultTarget }: MoveStructureDialogProps) {
  return (
    <Dialog open={subject !== null} onOpenChange={onOpenChange}>
      {subject ? (
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{TITLE[subject.kind]({ name: subject.name })}</DialogTitle>
            <DialogDescription>{m.shell.moveDescription}</DialogDescription>
          </DialogHeader>
          <MoveForm
            key={`${subject.kind}:${subject.id}`}
            subject={subject}
            spaces={spaces}
            localOnly={localOnlyPolicyOf(localOnlySpaceIds, localOnlyFailed)}
            onRetryLocalOnly={onRetryLocalOnly}
            defaultTarget={defaultTarget}
            onCancel={() => {
              onOpenChange(false);
            }}
            onSubmit={onSubmit}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export { MoveStructureDialog, type MoveStructureDialogProps };

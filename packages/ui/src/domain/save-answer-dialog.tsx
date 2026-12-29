import { m } from '@physalis/i18n';
import { TriangleAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '#components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog';
import { Input } from '#components/input';
import { Label } from '#components/label';
import type { HierarchyTarget, SpaceNode } from '#lib/domain';

import { HierarchyPicker } from './hierarchy-picker';

export type SaveAnswerKind = 'doc' | 'task';

const VERB: Record<SaveAnswerKind, string> = { doc: m.chat.saveAsDoc, task: m.chat.saveAsTask };

const DESCRIPTION: Record<SaveAnswerKind, string> = {
  doc: m.chat.saveDocDescription,
  task: m.chat.saveTaskDescription,
};

const SELECTABLE: Record<SaveAnswerKind, readonly HierarchyTarget['kind'][]> = { doc: ['space', 'folder', 'list'], task: ['list'] };

interface SaveAnswerPanelProps {
  kind: SaveAnswerKind;
  spaces: SpaceNode[];
  defaultTitle: string;
  defaultTarget?: HierarchyTarget | null;
  pending?: boolean;
  error?: string | null;
  onSave: (request: { title: string; target: HierarchyTarget }) => void;
  onCancel: () => void;
}

function SaveAnswerPanel({ kind, spaces, defaultTitle, defaultTarget = null, pending = false, error = null, onSave, onCancel }: SaveAnswerPanelProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [target, setTarget] = useState<HierarchyTarget | null>(defaultTarget);
  const titleId = useId();
  const titleHelpId = useId();
  const targetId = useId();
  const targetHelpId = useId();
  const trimmed = title.trim();
  const targetLabel = kind === 'doc' ? m.chat.whereToSave : m.chat.list;
  const canSave = target !== null && trimmed !== '' && !pending;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) onSave({ title: trimmed, target });
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={titleId}>{m.chat.title}</Label>
        <Input
          id={titleId}
          value={title}
          maxLength={200}
          aria-invalid={trimmed === '' ? true : undefined}
          aria-describedby={trimmed === '' ? titleHelpId : undefined}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
        {trimmed === '' ? (
          <p id={titleHelpId} className="text-xs text-destructive">
            {m.chat.writeTitle}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={targetId}>{targetLabel}</Label>
        <HierarchyPicker
          id={targetId}
          aria-describedby={targetHelpId}
          spaces={spaces}
          value={target}
          selectable={SELECTABLE[kind]}
          label={targetLabel}
          placeholder={kind === 'doc' ? m.chat.chooseWhere : m.chat.chooseList}
          onChange={setTarget}
        />
        <p id={targetHelpId} className="text-xs text-muted-foreground">
          {kind === 'doc' ? m.chat.docTargetHint : m.chat.taskTargetHint}
        </p>
      </div>

      {error ? (
        <p role="alert" className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/8 px-3 py-2 text-sm">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1 text-pretty">
            <span className="font-semibold">{m.chat.saveFailed}</span> {error}
          </span>
        </p>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" disabled={!canSave} loading={pending}>
          {VERB[kind]}
        </Button>
      </div>
    </form>
  );
}

interface SaveAnswerDialogProps extends Omit<SaveAnswerPanelProps, 'onCancel'> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function SaveAnswerDialog({ open, onOpenChange, ...panel }: SaveAnswerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{VERB[panel.kind]}</DialogTitle>
          <DialogDescription>{DESCRIPTION[panel.kind]}</DialogDescription>
        </DialogHeader>
        <SaveAnswerPanel
          {...panel}
          onCancel={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

export { SaveAnswerDialog, SaveAnswerPanel, type SaveAnswerDialogProps, type SaveAnswerPanelProps };

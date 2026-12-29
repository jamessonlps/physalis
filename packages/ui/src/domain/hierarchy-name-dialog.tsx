import { m } from '@physalis/i18n';
import { useId, useState } from 'react';

import { Button } from '#components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/dialog';
import { Input } from '#components/input';
import { Label } from '#components/label';

export type HierarchyKind = 'space' | 'folder' | 'list';

const TEXTS: Record<
  HierarchyKind,
  { new: string; newIn: (p: { parent: string }) => string; rename: string; field: string; missing: string; create: string; placeholder: string }
> = {
  space: {
    new: m.shell.newSpace,
    newIn: m.shell.newSpaceIn,
    rename: m.shell.renameSpace,
    field: m.shell.spaceName,
    missing: m.shell.spaceNameMissing,
    create: m.shell.createSpace,
    placeholder: m.shell.spacePlaceholder,
  },
  folder: {
    new: m.shell.newFolder,
    newIn: m.shell.newFolderIn,
    rename: m.shell.renameFolder,
    field: m.shell.folderName,
    missing: m.shell.folderNameMissing,
    create: m.shell.createFolder,
    placeholder: m.shell.folderPlaceholder,
  },
  list: {
    new: m.shell.newList,
    newIn: m.shell.newListIn,
    rename: m.shell.renameList,
    field: m.shell.listName,
    missing: m.shell.listNameMissing,
    create: m.shell.createList,
    placeholder: m.shell.listPlaceholder,
  },
};

export type HierarchyNameRequest =
  | { mode: 'create'; kind: HierarchyKind; parentName: string | null }
  | { mode: 'rename'; kind: HierarchyKind; currentName: string };

interface HierarchyNameDialogProps {
  /** null closes the dialog. */
  request: HierarchyNameRequest | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (name: string) => void;
}

function titleOf(request: HierarchyNameRequest): string {
  const texts = TEXTS[request.kind];
  if (request.mode === 'rename') return texts.rename;
  return request.parentName ? texts.newIn({ parent: request.parentName }) : texts.new;
}

function NameForm({ request, onCancel, onSubmit }: { request: HierarchyNameRequest; onCancel: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = useState(request.mode === 'rename' ? request.currentName : '');
  const [touched, setTouched] = useState(false);
  const inputId = useId();
  const errorId = useId();
  const texts = TEXTS[request.kind];
  const empty = name.trim() === '';
  const unchanged = request.mode === 'rename' && name.trim() === request.currentName;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (empty || unchanged) return;
        onSubmit(name.trim());
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={inputId}>{texts.field}</Label>
        <Input
          id={inputId}
          autoFocus
          placeholder={texts.placeholder}
          value={name}
          maxLength={80}
          aria-invalid={(touched && empty) || undefined}
          aria-describedby={touched && empty ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        {touched && empty ? (
          <p id={errorId} className="text-xs text-destructive">
            {texts.missing}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" disabled={unchanged}>
          {request.mode === 'rename' ? m.shell.rename : texts.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

function HierarchyNameDialog({ request, onOpenChange, onSubmit }: HierarchyNameDialogProps) {
  return (
    <Dialog open={request !== null} onOpenChange={onOpenChange}>
      {request ? (
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{titleOf(request)}</DialogTitle>
            <DialogDescription>
              {request.mode === 'rename'
                ? m.shell.renameDescription
                : request.kind === 'list'
                  ? m.shell.newListDescription
                  : request.kind === 'folder'
                    ? m.shell.newFolderDescription
                    : m.shell.newSpaceDescription}
            </DialogDescription>
          </DialogHeader>
          <NameForm
            key={`${request.mode}:${request.kind}:${request.mode === 'rename' ? request.currentName : (request.parentName ?? '')}`}
            request={request}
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

export { HierarchyNameDialog, type HierarchyNameDialogProps };

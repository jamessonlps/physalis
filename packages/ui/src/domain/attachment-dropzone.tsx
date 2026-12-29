import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CircleAlertIcon, UploadIcon } from 'lucide-react';
import { useId, useRef, useState, type DragEvent } from 'react';

import { Button } from '#components/button';
import { attachmentProblem } from '#lib/workspace';
import { focusRing } from '#lib/styles';

interface AttachmentDropzoneProps {
  /** Accepted files (already without the rejected ones); whoever wires the data starts the upload. */
  onFiles: (files: File[]) => void;
  /** No files yet: large zone with the explanation. With files: a low strip, only to add more. */
  compact?: boolean;
  disabled?: boolean;
  /** Rejections already shown on mount (for stories). */
  defaultProblems?: string[];
  className?: string;
}

function AttachmentDropzone({ onFiles, compact = false, disabled = false, defaultProblems = [], className }: AttachmentDropzoneProps) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [problems, setProblems] = useState<string[]>(defaultProblems);

  function accept(list: FileList | null) {
    const files = list ? Array.from(list) : [];
    if (files.length === 0) return;
    const rejected = files.flatMap((file) => attachmentProblem(file) ?? []);
    setProblems(rejected);
    const valid = files.filter((file) => attachmentProblem(file) === null);
    if (valid.length > 0) onFiles(valid);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setOver(false);
    if (!disabled) accept(event.dataTransfer.files);
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div
        data-slot="attachment-dropzone"
        data-over={over || undefined}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => {
          setOver(false);
        }}
        onDrop={onDrop}
        className={cn(
          'flex items-center rounded-lg border border-dashed border-input text-sm transition-colors duration-fast',
          compact ? 'flex-row gap-3 px-3 py-2' : 'flex-col gap-2 px-4 py-6 text-center',
          over && 'border-primary bg-primary/6',
          disabled && 'opacity-60',
        )}
      >
        <UploadIcon aria-hidden className={cn('shrink-0 text-muted-foreground', compact ? 'size-4' : 'size-5')} />
        <p className="min-w-0 flex-1 text-muted-foreground">
          {over ? (
            <span className="font-semibold text-primary">{m.tasks.dropToAttach}</span>
          ) : compact ? (
            m.tasks.dropOrChoose
          ) : (
            <>
              <span className="block font-semibold text-foreground">{m.tasks.dropHere}</span>
              <span className="block">{m.tasks.dropHint}</span>
            </>
          )}
        </p>
        <input
          ref={input}
          id={inputId}
          type="file"
          multiple
          disabled={disabled}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            accept(event.target.files);
            event.target.value = '';
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          className={focusRing}
          onClick={() => {
            input.current?.click();
          }}
        >
          {m.tasks.chooseFiles}
        </Button>
      </div>
      {problems.length > 0 ? (
        <ul role="alert" className="flex flex-col gap-0.5 text-sm text-destructive">
          {problems.map((problem) => (
            <li key={problem} className="flex items-start gap-1.5">
              <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>{m.tasks.fileRejected({ problem })}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export { AttachmentDropzone, type AttachmentDropzoneProps };

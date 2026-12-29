import { m } from '@physalis/i18n';
import { cn } from 'cn';
import type { PlateElementProps, PlateLeafProps } from 'platejs/react';
import { createContext, useContext, type CSSProperties, type ReactNode } from 'react';

import { RefChip } from '#domain/ref-chip';
import { isDocMentionRef, safeDocLink } from '#lib/doc-block-editor';
import { focusRing } from '#lib/styles';

interface DocEditorCallbacks {
  onOpenTask?: ((ref: string) => void) | undefined;
  onOpenDoc?: ((ref: string) => void) | undefined;
}

export const DocEditorCallbacksContext = createContext<DocEditorCallbacks>({});

const INDENT_STEP_REM = 1.5;

export function indentStyle(element: Record<string, unknown>): CSSProperties | undefined {
  const indent = element['indent'];
  return typeof indent === 'number' && indent > 0 ? { marginInlineStart: `${String(indent * INDENT_STEP_REM)}rem` } : undefined;
}

function Paragraph({ attributes, children, element }: PlateElementProps) {
  const done = element['listStyleType'] === 'todo' && element['checked'] === true;
  return (
    <p
      {...attributes}
      style={indentStyle(element)}
      className={cn(typeof element['listStyleType'] === 'string' && 'my-1.5', done && 'text-muted-foreground line-through')}
    >
      {children}
    </p>
  );
}

function heading(tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6') {
  const Tag = tag;
  return function Heading({ attributes, children, element }: PlateElementProps) {
    return (
      <Tag {...attributes} style={indentStyle(element)}>
        {children}
      </Tag>
    );
  };
}

function Blockquote({ attributes, children }: PlateElementProps) {
  return <blockquote {...attributes}>{children}</blockquote>;
}

function HorizontalRule({ attributes, children }: PlateElementProps) {
  return (
    <div {...attributes}>
      <div contentEditable={false}>
        <hr />
      </div>
      {children}
    </div>
  );
}

function CodeBlock({ attributes, children }: PlateElementProps) {
  return (
    <pre {...attributes} spellCheck={false}>
      <code>{children}</code>
    </pre>
  );
}

function CodeLine({ attributes, children }: PlateElementProps) {
  return <div {...attributes}>{children}</div>;
}

function Table({ attributes, children }: PlateElementProps) {
  return (
    <div {...attributes} className="overflow-x-auto">
      <table className="min-w-full table-fixed">
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function TableRow({ attributes, children }: PlateElementProps) {
  return <tr {...attributes}>{children}</tr>;
}

function TableHeaderCell({ attributes, children }: PlateElementProps) {
  return (
    <th {...attributes} className="min-w-32 border border-border bg-muted/60 align-top [&_p]:my-0">
      {children}
    </th>
  );
}

function TableCell({ attributes, children }: PlateElementProps) {
  return (
    <td {...attributes} className="min-w-32 border border-border align-top [&_p]:my-0">
      {children}
    </td>
  );
}

function Link({ attributes, children, element }: PlateElementProps) {
  const url = element['url'];
  const href = typeof url === 'string' ? safeDocLink(url) : null;
  if (href === null) return <span {...attributes}>{children}</span>;
  return (
    <a
      {...attributes}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={m.docs.linkOpenHint}
      onClick={(event) => {
        if (!event.ctrlKey && !event.metaKey) event.preventDefault();
      }}
    >
      {children}
    </a>
  );
}

function Mention({ attributes, children, element }: PlateElementProps) {
  const { onOpenTask, onOpenDoc } = useContext(DocEditorCallbacksContext);
  const value = element['value'];
  const ref = typeof value === 'string' && isDocMentionRef(value) ? value : null;
  if (ref === null) return <span {...attributes}>{children}</span>;
  const open = ref.startsWith('TASK-') ? onOpenTask : onOpenDoc;
  return (
    <span {...attributes} contentEditable={false} data-mention-ref={ref} className="inline-block align-baseline">
      {open ? (
        <button
          type="button"
          aria-label={m.docs.openRef({ ref })}
          className={cn('cursor-pointer rounded-xs', focusRing)}
          onClick={() => {
            open(ref);
          }}
        >
          <RefChip code={ref} />
        </button>
      ) : (
        <RefChip code={ref} />
      )}
      {children}
    </span>
  );
}

function mark(tag: 'strong' | 'em' | 'u' | 's' | 'code') {
  const Tag = tag;
  return function Mark({ attributes, children }: PlateLeafProps): ReactNode {
    return <Tag {...attributes}>{children}</Tag>;
  };
}

export const DOC_EDITOR_COMPONENTS = {
  p: Paragraph,
  h1: heading('h2'),
  h2: heading('h3'),
  h3: heading('h4'),
  h4: heading('h5'),
  h5: heading('h6'),
  h6: heading('h6'),
  blockquote: Blockquote,
  hr: HorizontalRule,
  code_block: CodeBlock,
  code_line: CodeLine,
  table: Table,
  tr: TableRow,
  th: TableHeaderCell,
  td: TableCell,
  a: Link,
  mention: Mention,
  bold: mark('strong'),
  italic: mark('em'),
  underline: mark('u'),
  strikethrough: mark('s'),
  code: mark('code'),
};

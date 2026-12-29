import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { useMemo, type ComponentProps, type ReactNode } from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { DOC_REF_PATTERN, linkRefs, REF_LINK_PREFIX, refTitleOf, TASK_REF_PATTERN } from '#lib/markdown-refs';

import { RefChip } from './ref-chip';

function omitNode<T extends { node?: unknown }>(props: T): Omit<T, 'node'> {
  const rest = { ...props };
  delete rest.node;
  return rest;
}

function SafeLink({ href, children, props }: { href: string | undefined; children: ReactNode; props: ComponentProps<'a'> }) {
  if (href === undefined || href === '') return <span>{children}</span>;
  return (
    <a {...props} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

const baseComponents: Components = {
  h1: (props) => <h3 {...omitNode(props)} />,
  h2: (props) => <h3 {...omitNode(props)} />,
  h3: (props) => <h4 {...omitNode(props)} />,
  h4: (props) => <h5 {...omitNode(props)} />,
  a: ({ href, children, ...props }) => <SafeLink href={href} props={omitNode(props)}>{children}</SafeLink>,
  table: (props) => (
    <div className="overflow-x-auto">
      <table {...omitNode(props)} />
    </div>
  ),
  img: ({ alt }) => <span className="text-muted-foreground">{m.docs.imagePlaceholder({ alt: alt ?? '' })}</span>,
};

const docComponents: Components = {
  ...baseComponents,
  h1: (props) => <h2 {...omitNode(props)} />,
  h2: (props) => <h3 {...omitNode(props)} />,
  h3: (props) => <h4 {...omitNode(props)} />,
  h4: (props) => <h5 {...omitNode(props)} />,
};

interface MarkdownTextProps {
  children: string;
  className?: string;
  /** Refs like TASK-123 become RefChip; with onOpenRef, the chip opens the task. */
  refs?: boolean;
  /** With `refs`, the doc refs (DOC-3) also become RefChip. Default `false`: the chat and the tasks only recognize TASK-n. */
  docRefs?: boolean;
  /**
   * With `refs`, the known title of each ref (`{ 'DOC-12': 'Plan' }`): the chip reads `DOC-12 · Plan`. A ref without a title (a doc
   * the person does not see, one not read yet) stays as the code alone.
   */
  refTitles?: Readonly<Record<string, string>> | undefined;
  onOpenRef?: (ref: string) => void;
  /**
   * Draws an internal link (href starting with #) the way the caller wants, like
   * the chat citations; return undefined for the common link. Keep the function
   * stable (useCallback): replacing it on every render redraws the links and closes open popovers.
   */
  renderLink?: (href: string, label: ReactNode) => ReactNode;
  /**
   * Draws each fenced code block (```). Receives the text and the language,
   * or null without a language. Keep the function stable (useCallback).
   */
  renderCodeBlock?: (code: string, language: string | null) => ReactNode;
  /** doc: reading typography of a doc (bigger text, headings that go up in scale, h1 becomes h2); the default serves descriptions and the chat. */
  variant?: 'default' | 'doc';
}

type HastElement = NonNullable<ExtraProps['node']>;

function codeBlockOf(node: HastElement | undefined): { code: string; language: string | null } | null {
  const codeNode = node?.children.find((child) => child.type === 'element' && child.tagName === 'code');
  if (codeNode?.type !== 'element') return null;
  const className = codeNode.properties['className'];
  const classes = Array.isArray(className) ? className : [];
  const marker = classes.find((item) => typeof item === 'string' && item.startsWith('language-'));
  const code = codeNode.children.map((child) => (child.type === 'text' ? child.value : '')).join('');
  return { code: code.replace(/\n$/, ''), language: typeof marker === 'string' ? marker.slice('language-'.length) : null };
}

function MarkdownText({
  children,
  className,
  refs = false,
  docRefs = false,
  refTitles,
  onOpenRef,
  renderLink,
  renderCodeBlock,
  variant = 'default',
}: MarkdownTextProps) {
  const components = useMemo<Components>(() => {
    const base = variant === 'doc' ? docComponents : baseComponents;
    if (!refs && !renderLink && !renderCodeBlock) return base;
    return {
      ...base,
      ...(renderCodeBlock
        ? {
            pre: ({ node, ...props }) => {
              const block = codeBlockOf(node);
              return block ? renderCodeBlock(block.code, block.language) : <pre {...props} />;
            },
          }
        : {}),
      a: ({ href, children: label, ...props }) => {
        if (href?.startsWith('#') === true && renderLink) {
          const custom = renderLink(href, label);
          if (custom !== undefined) return custom;
        }
        if (refs && href?.startsWith(REF_LINK_PREFIX) === true) {
          const ref = href.slice(REF_LINK_PREFIX.length);
          const chip = <RefChip code={ref} title={refTitleOf(refTitles, ref)} />;
          return onOpenRef ? (
            <button
              type="button"
              aria-label={m.docs.openRef({ ref })}
              className="cursor-pointer align-baseline"
              onClick={() => {
                onOpenRef(ref);
              }}
            >
              {chip}
            </button>
          ) : (
            chip
          );
        }
        return (
          <SafeLink href={href} props={omitNode(props)}>
            {label}
          </SafeLink>
        );
      },
    };
  }, [variant, refs, refTitles, onOpenRef, renderLink, renderCodeBlock]);

  return (
    <div data-slot="markdown" className={cn(variant === 'doc' ? 'prose-doc' : 'prose', className)}>
      <Markdown remarkPlugins={[remarkGfm]} components={components}>
        {refs ? linkRefs(children, docRefs ? DOC_REF_PATTERN : TASK_REF_PATTERN) : children}
      </Markdown>
    </div>
  );
}

export { MarkdownText };

import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import type { CodeToken, CodeTokenKind } from '#lib/highlight';

const KIND_CLASS: Record<CodeTokenKind, string> = {
  keyword: 'text-code-keyword',
  string: 'text-code-string',
  number: 'text-code-number',
  comment: 'text-code-comment italic',
  function: 'text-code-function',
};

interface Highlighted {
  code: string;
  language: string;
  tokens: CodeToken[] | null;
}

function useHighlight(code: string, language: string | null): CodeToken[] | null {
  const [result, setResult] = useState<Highlighted | null>(null);

  useEffect(() => {
    if (language === null) return undefined;
    let cancelled = false;
    void import('#lib/highlight').then((module) => {
      if (!cancelled) setResult({ code, language, tokens: module.highlightCode(code, language) });
    });
    return () => {
      cancelled = true;
    };
  }, [code, language]);

  return result !== null && result.code === code && result.language === language ? result.tokens : null;
}

const LANGUAGE_LABEL: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  typescript: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  javascript: 'JavaScript',
  json: 'JSON',
  sql: 'SQL',
  bash: 'Terminal',
  sh: 'Terminal',
  shell: 'Terminal',
  console: 'Terminal',
  python: 'Python',
  py: 'Python',
  css: 'CSS',
  html: 'HTML',
  xml: 'XML',
  yaml: 'YAML',
  yml: 'YAML',
  diff: m.chat.codeDiff,
};

interface CodeBlockProps {
  code: string;
  /** Language of the block (ts, sql, bash...); without it, the code shows without colors. */
  language?: string | null;
  /** With this function the "Copy" button appears; the parent copies and warns. */
  onCopy?: (code: string) => void;
  className?: string;
}

function CodeBlock({ code, language = null, onCopy, className }: CodeBlockProps) {
  const tokens = useHighlight(code, language);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => {
      setCopied(false);
    }, 1400);
    return () => {
      window.clearTimeout(timer);
    };
  }, [copied]);

  const label = language === null ? m.chat.code : (LANGUAGE_LABEL[language.toLowerCase()] ?? language);
  const body: ReactNode =
    tokens === null
      ? code
      : tokens.map((token, index) => (
          <span key={index} className={token.kind === null ? undefined : KIND_CLASS[token.kind]}>
            {token.text}
          </span>
        ));

  return (
    <figure
      data-slot="code-block"
      className={cn('my-3 overflow-hidden rounded-md border border-border bg-code-background text-code-foreground', className)}
    >
      <figcaption className="flex h-8 items-center justify-between gap-2 border-b border-border pr-1 pl-3">
        <span className="text-xs font-semibold text-muted-foreground">{label}</span>
        {onCopy ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={copied ? m.chat.codeCopied : m.chat.copyCodeOf({ language: label })}
                onClick={() => {
                  onCopy(code);
                  setCopied(true);
                }}
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{copied ? m.chat.copied : m.chat.copyCode}</TooltipContent>
          </Tooltip>
        ) : null}
      </figcaption>
      <pre
        tabIndex={0}
        aria-label={m.chat.codeOf({ language: label })}
        className="my-0 overflow-x-auto rounded-none border-0 bg-transparent p-3 font-mono text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:ring-inset"
      >
        <code className="bg-transparent p-0 font-mono">{body}</code>
      </pre>
    </figure>
  );
}

export { CodeBlock, type CodeBlockProps };

import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { createLowlight } from 'lowlight';

export type CodeTokenKind = 'keyword' | 'string' | 'number' | 'comment' | 'function';

export interface CodeToken {
  text: string;
  kind: CodeTokenKind | null;
}

const lowlight = createLowlight({ bash, css, diff, javascript, json, python, sql, typescript, xml, yaml });
lowlight.registerAlias({
  bash: ['sh', 'shell', 'zsh', 'console'],
  javascript: ['js', 'jsx', 'mjs'],
  typescript: ['ts', 'tsx'],
  python: ['py'],
  xml: ['html', 'svg'],
  yaml: ['yml'],
});

const KIND_BY_CLASS: Record<string, CodeTokenKind> = {
  'hljs-keyword': 'keyword',
  'hljs-built_in': 'keyword',
  'hljs-literal': 'keyword',
  'hljs-selector-tag': 'keyword',
  'hljs-meta': 'keyword',
  'hljs-type': 'keyword',
  'hljs-string': 'string',
  'hljs-regexp': 'string',
  'hljs-symbol': 'string',
  'hljs-bullet': 'string',
  'hljs-addition': 'string',
  'hljs-number': 'number',
  'hljs-deletion': 'number',
  'hljs-comment': 'comment',
  'hljs-quote': 'comment',
  'hljs-doctag': 'comment',
  'hljs-title': 'function',
  'hljs-attr': 'function',
  'hljs-name': 'function',
  'hljs-section': 'function',
  'hljs-selector-class': 'function',
  'hljs-selector-id': 'function',
  'hljs-property': 'function',
};

function kindOfClasses(classes: unknown, inherited: CodeTokenKind | null): CodeTokenKind | null {
  if (!Array.isArray(classes)) return inherited;
  for (const name of classes) {
    if (typeof name !== 'string') continue;
    const kind = KIND_BY_CLASS[name];
    if (kind) return kind;
  }
  return inherited;
}

type Node = ReturnType<typeof lowlight.highlight>['children'][number];

function collect(nodes: Node[], inherited: CodeTokenKind | null, out: CodeToken[]) {
  for (const node of nodes) {
    if (node.type === 'text') {
      const last = out[out.length - 1];
      if (last?.kind === inherited) last.text += node.value;
      else out.push({ text: node.value, kind: inherited });
    } else if (node.type === 'element') {
      collect(node.children, kindOfClasses(node.properties['className'], inherited), out);
    }
  }
}

export function isHighlightable(language: string | null): boolean {
  return language !== null && lowlight.registered(language);
}

export function highlightCode(code: string, language: string | null): CodeToken[] | null {
  if (language === null || !lowlight.registered(language)) return null;
  const tokens: CodeToken[] = [];
  collect(lowlight.highlight(language, code).children, null, tokens);
  return tokens;
}

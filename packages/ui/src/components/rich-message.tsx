import { parseRich, type RichNode } from '@physalis/i18n';
import { Fragment, type ReactNode } from 'react';

export interface RichMessageProps {
  text: string;
  marks: Record<string, (children: ReactNode) => ReactNode>;
}

function render(nodes: RichNode[], marks: RichMessageProps['marks']): ReactNode[] {
  return nodes.map((node, index) => {
    if (node.kind === 'text') return node.text;
    const children = render(node.children, marks);
    const mark = Object.hasOwn(marks, node.name) ? marks[node.name] : undefined;
    return <Fragment key={index}>{mark ? mark(children) : children}</Fragment>;
  });
}

export function RichMessage({ text, marks }: RichMessageProps) {
  return <>{render(parseRich(text), marks)}</>;
}

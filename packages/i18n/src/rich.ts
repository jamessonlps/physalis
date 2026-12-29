export type RichNode =
  | { kind: 'text'; text: string }
  | { kind: 'mark'; name: string; children: RichNode[] };

const MARK = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)(\/?)>/g;

interface OpenMark {
  name: string;
  source: string;
  children: RichNode[];
}

export function parseRich(message: string): RichNode[] {
  const root: OpenMark = { name: '', source: '', children: [] };
  const open: OpenMark[] = [];
  let end = 0;
  const current = (): OpenMark => open.at(-1) ?? root;
  const text = (value: string) => {
    if (value === '') return;
    const last = current().children.at(-1);
    if (last?.kind === 'text') last.text += value;
    else current().children.push({ kind: 'text', text: value });
  };

  for (const match of message.matchAll(MARK)) {
    const [source, closing, , selfClosing] = match;
    const name = String(match[2]);
    text(message.slice(end, match.index));
    end = match.index + source.length;
    const done = closing && !selfClosing && open.at(-1)?.name === name ? open.pop() : undefined;
    if (done) {
      current().children.push({ kind: 'mark', name, children: done.children });
    } else if (!closing && selfClosing) {
      current().children.push({ kind: 'mark', name, children: [] });
    } else if (!closing) {
      open.push({ name, source, children: [] });
    } else {
      text(source);
    }
  }
  text(message.slice(end));

  for (let unclosed = open.pop(); unclosed; unclosed = open.pop()) {
    text(unclosed.source);
    for (const child of unclosed.children) {
      if (child.kind === 'text') text(child.text);
      else current().children.push(child);
    }
  }
  return root.children;
}

import { CHAT_EXCERPT_MAX, ChatCitation, type ChatSource, type ChatTaskCard } from '@physalis/contracts';

export interface NumberedSource {
  readonly n: number;
  readonly source: ChatSource;
}

export interface VerifiedCitations {
  readonly citations: ChatCitation[];
  readonly tasks: ChatTaskCard[];
  readonly unsupported: number;
}

const CODE_SPLIT = /(```[\s\S]*?```|`[^`\n]*`)/;
const MARKER = /\[(\d{1,3})\](?!\()/g;
const REF = /\b(?:TASK|DOC|FILE)-[1-9]\d*\b/g;

function prose(text: string): string {
  return text
    .split(CODE_SPLIT)
    .filter((_part, index) => index % 2 === 0)
    .join('\n');
}

function citedNumbers(text: string): number[] {
  const numbers: number[] = [];
  for (const match of text.matchAll(MARKER)) {
    const startsLine = match.index === 0 || text[match.index - 1] === '\n';
    if (startsLine && text[match.index + match[0].length] === ':') continue;
    const n = Number(match[1]);
    if (!numbers.includes(n)) numbers.push(n);
  }
  return numbers;
}

export function verifyCitations(text: string, sources: readonly NumberedSource[]): VerifiedCitations {
  const body = prose(text);
  const byNumber = new Map(sources.map((entry) => [entry.n, entry.source]));
  const citations: ChatCitation[] = [];
  const tasks: ChatTaskCard[] = [];
  let unsupported = 0;
  for (const n of citedNumbers(body)) {
    const source = byNumber.get(n);
    if (source?.citable !== true) {
      unsupported += 1;
      continue;
    }
    citations.push(
      ChatCitation.parse({
        n,
        kind: source.kind,
        ref: source.ref,
        title: source.title,
        revision: source.revision,
        excerpt: source.excerpt.slice(0, CHAT_EXCERPT_MAX),
        where: source.where,
        fileId: source.kind === 'file' ? source.id : null,
      }),
    );
    if (source.task !== null) tasks.push(source.task);
  }
  const known = new Set(sources.flatMap((entry) => [...(entry.source.ref === null ? [] : [entry.source.ref]), ...entry.source.mentions]));
  const refs = new Set(body.match(REF) ?? []);
  for (const ref of refs) if (!known.has(ref)) unsupported += 1;
  citations.sort((a, b) => a.n - b.n);
  return { citations, tasks, unsupported };
}

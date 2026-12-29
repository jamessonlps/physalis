import { ElementApi, nanoid, type Descendant, type TElement, type Value } from 'platejs';
import * as Y from 'yjs';
import { z } from 'zod';
import { NODE_ID_OPTIONS, NODE_KEYS, SHARED_TYPE } from './schema.ts';

const ID_KEY = NODE_ID_OPTIONS.idKey;

const INLINE_TYPES: ReadonlySet<unknown> = new Set([NODE_KEYS.link, NODE_KEYS.mention]);

export function newBlockId(): string {
  return nanoid(10);
}

function idOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export interface BlockIdProblem {
  readonly path: readonly number[];
  readonly kind: 'missing' | 'duplicated';
}

export function blockIdProblems(value: Value): BlockIdProblem[] {
  const problems: BlockIdProblem[] = [];
  const seen = new Set<string>();
  const visit = (node: unknown, path: readonly number[]): void => {
    if (!ElementApi.isElement(node)) return;
    if (!INLINE_TYPES.has(node.type)) {
      const id = idOf(node[ID_KEY]);
      if (id === null) problems.push({ path, kind: 'missing' });
      else if (seen.has(id)) problems.push({ path, kind: 'duplicated' });
      else seen.add(id);
    }
    node.children.forEach((child, index) => {
      visit(child, [...path, index]);
    });
  };
  value.forEach((node, index) => {
    visit(node, [index]);
  });
  return problems;
}

const Delta = z.array(z.object({ insert: z.unknown() }));

function elementsOf(text: Y.XmlText): Y.XmlText[] {
  return Delta.parse(text.toDelta()).flatMap(({ insert }) => (insert instanceof Y.XmlText ? [insert] : []));
}

export function repairBlockIds(doc: Y.Doc, origin: unknown = null, createId: () => string = newBlockId): boolean {
  const root = doc.get(SHARED_TYPE, Y.XmlText);
  const fixes: Y.XmlText[] = [];
  const seen = new Set<string>();
  const visit = (element: Y.XmlText): void => {
    if (!INLINE_TYPES.has(element.getAttribute('type'))) {
      const id = idOf(element.getAttribute(ID_KEY));
      if (id === null || seen.has(id)) fixes.push(element);
      else seen.add(id);
    }
    for (const child of elementsOf(element)) visit(child);
  };
  for (const element of elementsOf(root)) visit(element);
  if (fixes.length === 0) return false;
  doc.transact(() => {
    for (const element of fixes) {
      let id = createId();
      while (seen.has(id)) id = createId();
      seen.add(id);
      element.setAttribute(ID_KEY, id);
    }
  }, origin);
  return true;
}

export function withUniqueBlockIds(value: Value, taken: ReadonlySet<string>): Value {
  const used = new Set(taken);
  const visitElement = (node: TElement): TElement => {
    const children = node.children.map(visitChild);
    if (INLINE_TYPES.has(node.type)) return { ...node, children };
    let id = idOf(node[ID_KEY]);
    while (id === null || used.has(id)) id = newBlockId();
    used.add(id);
    return { ...node, [ID_KEY]: id, children };
  };
  const visitChild = (node: Descendant): Descendant => (ElementApi.isElement(node) ? visitElement(node) : node);
  return value.map(visitElement);
}

export function blockIdsOf(value: Value): Set<string> {
  const ids = new Set<string>();
  const visit = (node: unknown): void => {
    if (!ElementApi.isElement(node)) return;
    const id = INLINE_TYPES.has(node.type) ? null : idOf(node[ID_KEY]);
    if (id !== null) ids.add(id);
    node.children.forEach(visit);
  };
  value.forEach(visit);
  return ids;
}

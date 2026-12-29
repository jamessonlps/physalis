import { ElementApi, type Descendant, type TElement, type Value } from 'platejs';

export function withoutBlockIds(value: Value): Value {
  const visitElement = (node: TElement): TElement => {
    const copy: TElement = { ...node, children: node.children.map(visitChild) };
    delete copy['id'];
    return copy;
  };
  const visitChild = (node: Descendant): Descendant => (ElementApi.isElement(node) ? visitElement(node) : node);
  return value.map(visitElement);
}

export function blockIdsInOrder(value: Value): unknown[] {
  const ids: unknown[] = [];
  const visit = (node: Descendant): void => {
    if (!ElementApi.isElement(node)) return;
    if ('id' in node) ids.push(node['id']);
    node.children.forEach(visit);
  };
  value.forEach(visit);
  return ids;
}

import { m } from '@physalis/i18n';
import type { PlateElementProps } from 'platejs/react';
import type { ReactNode } from 'react';

import { Checkbox } from '#components/checkbox';
import { DOC_LIST_STYLES } from '#lib/doc-block-editor';

function ListItem({ children, element, editor }: PlateElementProps): ReactNode {
  const style = element['listStyleType'];
  const todo = style === DOC_LIST_STYLES.todo;
  const ordered = style === DOC_LIST_STYLES.numbered;
  const start = typeof element['listStart'] === 'number' ? element['listStart'] : undefined;
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag
      className="relative m-0 p-0"
      style={{ listStyleType: todo ? 'none' : typeof style === 'string' ? style : 'disc' }}
      {...(ordered && start !== undefined ? { start } : {})}
    >
      <li className="my-0 pl-0">
        {todo ? (
          <span contentEditable={false} className="absolute -start-6 top-1.5 select-none">
            <Checkbox
              aria-label={m.docs.taskItemDone}
              checked={element['checked'] === true}
              onCheckedChange={(value) => {
                const path = editor.api.findPath(element);
                if (path) editor.tf.setNodes({ checked: value === true }, { at: path });
              }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
            />
          </span>
        ) : null}
        {children}
      </li>
    </Tag>
  );
}

export function renderListBelowNodes(props: PlateElementProps): typeof ListItem | undefined {
  return typeof props.element['listStyleType'] === 'string' ? ListItem : undefined;
}

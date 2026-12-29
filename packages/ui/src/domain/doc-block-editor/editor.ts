import {
  BlockquoteRules,
  BoldRules,
  CodeRules,
  HeadingRules,
  ItalicRules,
  StrikethroughRules,
} from '@platejs/basic-nodes';
import {
  BlockquotePlugin,
  BoldPlugin,
  CodePlugin,
  H1Plugin,
  H2Plugin,
  H3Plugin,
  H4Plugin,
  H5Plugin,
  H6Plugin,
  HorizontalRulePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
} from '@platejs/basic-nodes/react';
import { CodeBlockRules } from '@platejs/code-block';
import { CodeBlockPlugin, CodeLinePlugin } from '@platejs/code-block/react';
import { LinkPlugin } from '@platejs/link/react';
import { BulletedListRules, OrderedListRules, TaskListRules } from '@platejs/list';
import { ListPlugin } from '@platejs/list/react';
import { MentionPlugin } from '@platejs/mention/react';
import { TablePlugin } from '@platejs/table/react';
import { slateNodesToInsertDelta, withYHistory, withYjs, YjsEditor } from '@slate-yjs/core';
import { ElementApi, nanoid, syncLegacyMethods, TrailingBlockPlugin, type Descendant, type TElement } from 'platejs';
import { createPlateEditor, Key, type PlateElementProps } from 'platejs/react';
import type { ReactNode } from 'react';
import { Editor, type Operation } from 'slate';
import { Doc, XmlText } from 'yjs';

import { DOC_NODE_ID_KEY, DOC_NODE_ID_OPTIONS, DOC_NODE_KEYS, DOC_SHARED_TYPE } from '#lib/doc-block-editor';

type EditorOptions = NonNullable<Parameters<typeof createPlateEditor>[0]>;
type ListRender = (props: PlateElementProps) => ((elementProps: PlateElementProps) => ReactNode) | undefined;

export interface DocEditorView {
  components?: NonNullable<EditorOptions['override']>['components'];
  listBelowNodes?: ListRender;
}

export function docEditorPlugins(listBelowNodes?: ListRender) {
  return [
    BlockquotePlugin.configure({ inputRules: [BlockquoteRules.markdown()] }),
    H1Plugin.configure({ inputRules: [HeadingRules.markdown()] }),
    H2Plugin.configure({ inputRules: [HeadingRules.markdown()] }),
    H3Plugin.configure({ inputRules: [HeadingRules.markdown()] }),
    H4Plugin,
    H5Plugin,
    H6Plugin,
    HorizontalRulePlugin,
    BoldPlugin.configure({ inputRules: [BoldRules.markdown()] }),
    ItalicPlugin.configure({ inputRules: [ItalicRules.markdown()] }),
    UnderlinePlugin.configure({ shortcuts: { toggle: { keys: [[Key.Mod, 'u']] } } }),
    StrikethroughPlugin.configure({
        inputRules: [StrikethroughRules.markdown()],
        shortcuts: { toggle: { keys: [[Key.Mod, Key.Shift, 'x']] } },
      }),
    CodePlugin.configure({ inputRules: [CodeRules.markdown()], shortcuts: { toggle: { keys: [[Key.Mod, 'e']] } } }),
    CodeBlockPlugin.configure({ inputRules: [CodeBlockRules.markdown({ on: 'match' })] }),
    CodeLinePlugin,
    LinkPlugin.configure({ options: { allowedSchemes: ['http', 'https', 'mailto'] } }),
    ListPlugin.configure({
      ...(listBelowNodes ? { render: { belowNodes: listBelowNodes } } : {}),
      inputRules: [
        BulletedListRules.markdown({ variant: '-' }),
        BulletedListRules.markdown({ variant: '*' }),
        OrderedListRules.markdown({ variant: '.' }),
        TaskListRules.markdown({ checked: false }),
        TaskListRules.markdown({ checked: true }),
      ],
    }),
    MentionPlugin.configure({ options: { triggerQuery: () => false } }),
    TablePlugin.configure({ options: { disableMerge: true } }),
    TrailingBlockPlugin,
  ];
}

export type DocBlockEditorInstance = ReturnType<typeof createInstance>;

function newBlockId(): string {
  return nanoid(10);
}

function idOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

interface BlockIdEditor {
  apply: (operation: Operation) => void;
  children: Descendant[];
  api: { isBlock: (node: Descendant) => boolean };
}

function identifyInserted(editor: BlockIdEditor, node: TElement): TElement {
  const used = new Set<string>();
  const collect = (child: Descendant): void => {
    if (!ElementApi.isElement(child)) return;
    const id = idOf(child[DOC_NODE_ID_KEY]);
    if (id !== null) used.add(id);
    child.children.forEach(collect);
  };
  editor.children.forEach(collect);
  const visitElement = (element: TElement): TElement => {
    const { _id: inserted, ...rest } = element;
    const children = element.children.map(visitChild);
    if (!editor.api.isBlock(element)) return { ...rest, children };
    let id = idOf(inserted) ?? idOf(element[DOC_NODE_ID_KEY]);
    if (id === null || used.has(id)) id = newBlockId();
    used.add(id);
    return { ...rest, [DOC_NODE_ID_KEY]: id, children };
  };
  const visitChild = (child: Descendant): Descendant => (ElementApi.isElement(child) ? visitElement(child) : child);
  return visitElement(node);
}

function isBlockAt(editor: BlockIdEditor, path: readonly number[]): boolean {
  let node: Descendant | undefined;
  let children: Descendant[] = editor.children;
  for (const index of path) {
    node = children[index];
    children = node !== undefined && ElementApi.isElement(node) ? node.children : [];
  }
  return node !== undefined && ElementApi.isElement(node) && editor.api.isBlock(node);
}

function withBlockId(editor: BlockIdEditor, operation: Operation): Operation {
  if (operation.type === 'insert_node' && ElementApi.isElement(operation.node)) return { ...operation, node: identifyInserted(editor, operation.node) };
  if (operation.type === 'split_node' && isBlockAt(editor, operation.path)) {
    return { ...operation, properties: Object.assign({}, operation.properties, { [DOC_NODE_ID_KEY]: newBlockId() }) };
  }
  return operation;
}

function withBlockIdsBeforeYjs<E extends BlockIdEditor & YjsEditor>(editor: E): E {
  const { apply } = editor;
  editor.apply = (operation) => {
    apply(YjsEditor.connected(editor) && YjsEditor.isLocal(editor) ? withBlockId(editor, operation) : operation);
  };
  return editor;
}

const INLINE_TYPES: ReadonlySet<unknown> = new Set([DOC_NODE_KEYS.link, DOC_NODE_KEYS.mention]);

function blockIdFilter(isRemote: () => boolean) {
  return ([node]: readonly [unknown, ...unknown[]]): boolean => !(ElementApi.isElement(node) && INLINE_TYPES.has(node.type)) && !isRemote();
}

function createInstance(ydoc: Doc, view: DocEditorView) {
  let remote: () => boolean = () => false;
  const editor = createPlateEditor({
    plugins: docEditorPlugins(view.listBelowNodes),
    nodeId: { ...DOC_NODE_ID_OPTIONS, filter: blockIdFilter(() => remote()) },
    skipInitialization: true,
    ...(view.components ? { override: { components: view.components } } : {}),
  });
  const shared = ydoc.get(DOC_SHARED_TYPE, XmlText);
  if (!Editor.isEditor(editor)) throw new TypeError('The Plate editor is not a Slate editor.');
  const bound = withBlockIdsBeforeYjs(withYHistory(withYjs(editor, shared, { autoConnect: false })));
  syncLegacyMethods(bound);
  remote = () => YjsEditor.connected(bound) && !YjsEditor.isLocal(bound);
  return bound;
}

export function createDocBlockEditor({
  ydoc,
  connect = true,
  view = {},
}: {
  ydoc: Doc;
  connect?: boolean;
  view?: DocEditorView;
}): DocBlockEditorInstance {
  const editor = createInstance(ydoc, view);
  if (connect) connectDocBlockEditor(editor);
  return editor;
}

export function connectDocBlockEditor(editor: DocBlockEditorInstance): void {
  if (YjsEditor.connected(editor)) return;
  YjsEditor.connect(editor);
  if (editor.children.length === 0) editor.tf.insertNodes({ type: DOC_NODE_KEYS.paragraph, children: [{ text: '' }] }, { at: [0] });
}

export function disconnectDocBlockEditor(editor: DocBlockEditorInstance): void {
  if (YjsEditor.connected(editor)) YjsEditor.disconnect(editor);
}

export function isDocBlockEditorConnected(editor: DocBlockEditorInstance): boolean {
  return YjsEditor.connected(editor);
}

export function seedDocYDoc(nodes: readonly Descendant[]): Doc {
  const ydoc = new Doc();
  ydoc.get(DOC_SHARED_TYPE, XmlText).applyDelta(slateNodesToInsertDelta([...nodes]));
  return ydoc;
}

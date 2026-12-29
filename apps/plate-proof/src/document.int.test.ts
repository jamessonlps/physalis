import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createSlateEditor, ElementApi } from 'platejs';
import { appendValue, projectMarkdown, readValue } from './document.ts';
import { agentParagraph, initialValue, schemaPlugins } from './schema.ts';
import { startCollaboration } from './server.ts';

describe('Y.Doc projection on the server', () => {
  it('serializes paragraph, heading and list as plain Markdown', () => {
    const doc = new Y.Doc();
    try {
      appendValue(doc, initialValue());
      expect(projectMarkdown(doc)).toBe('# Plate proof\n\nCollaborative document in memory.\n\n* Proof item\n\nEdit here.\n');
    } finally { doc.destroy(); }
  });

  it('keeps the inline void mention and projects only its ref', () => {
    const doc = new Y.Doc();
    try {
      appendValue(doc, agentParagraph('Ver', 'TASK-321'));
      const value = readValue(doc);
      const mention = value[0]?.children[1];
      const editor = createSlateEditor({ plugins: schemaPlugins });
      expect(mention).toEqual({ type: 'mention', value: 'TASK-321', children: [{ text: '' }] });
      if (!ElementApi.isElement(mention)) throw new Error('Mention missing.');
      expect(editor.api.isInline(mention)).toBe(true);
      expect(editor.api.isVoid(mention)).toBe(true);
      expect(projectMarkdown(doc)).toBe('Ver TASK-321\n');
    } finally { doc.destroy(); }
  });

  it('appends through Hocuspocus and reflects the change in the Y.Doc without replacing the blocks', async () => {
    const server = await startCollaboration();
    try {
      const before = server.read();
      await server.append('Server', 'TASK-987');
      const after = server.read();
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.slice(before.length)).toEqual([{
        type: 'p', children: [
          { text: 'Server ' },
          { type: 'mention', value: 'TASK-987', children: [{ text: '' }] },
        ],
      }]);
      expect(server.markdown()).toContain('Server TASK-987');
    } finally { await server.close(); }
  });

  it('keeps the projection when restoring the Yjs binary', () => {
    const doc = new Y.Doc();
    const restored = new Y.Doc();
    try {
      appendValue(doc, agentParagraph('Persisted', 'TASK-456'));
      Y.applyUpdate(restored, Y.encodeStateAsUpdate(doc));
      expect(readValue(restored)).toEqual(readValue(doc));
      expect(projectMarkdown(restored)).toBe('Persisted TASK-456\n');
    } finally { doc.destroy(); restored.destroy(); }
  });
});

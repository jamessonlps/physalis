import { describe, expect, it } from 'vitest';
import {
  ChatDocEditInput,
  DOC_EDIT_ITEMS_MAX,
  DOC_EDIT_PAYLOAD_MAX_BYTES,
  DOC_MAX_BYTES,
  DOC_OPERATION_ERRORS,
  DOC_OPERATIONS,
  DocEditPayload,
  EditDocInput,
  EditDocResponse,
  EditDocToolInput,
  EditDocToolOutput,
  MCP_TOOL_NAMES,
  SESSION_WRITE_OPERATIONS,
  applyDocMarkdownEdit,
  docEditPayloadFits,
  normalizeDocText,
  toDocEditPayload,
} from './index.ts';

const DOC_ID = '019a0000-0000-7000-8000-000000009001';
const OP_ID = '019a0000-0000-7000-8000-00000000a001';
const TRACE_ID = 'a'.repeat(32);

describe('[contracts:doc-edit] edit_doc contracts and pure Markdown edit engine', () => {
  it('[contracts:doc-edit] registers edit_doc at the end of MCP_TOOL_NAMES and inside DOC_OPERATIONS and SESSION_WRITE_OPERATIONS', () => {
    expect(MCP_TOOL_NAMES).toContain('edit_doc');
    expect(DOC_OPERATIONS).toContain('edit_doc');
    expect(SESSION_WRITE_OPERATIONS).toContain('edit_doc');
    expect(DOC_OPERATION_ERRORS).toContain('text_not_found');
    expect(DOC_OPERATION_ERRORS).toContain('ambiguous_match');
  });

  it('[contracts:doc-edit] EditDocInput, EditDocToolInput and ChatDocEditInput validate mutually exclusive modes and constraints', () => {
    const validEdits = EditDocInput.parse({ edits: [{ oldText: 'old', newText: 'new' }] });
    expect(validEdits).toEqual({ edits: [{ oldText: 'old', newText: 'new', replaceAll: false }] });

    const validDelete = EditDocInput.parse({ edits: [{ oldText: 'remove ', newText: '' }] });
    expect(validDelete).toEqual({ edits: [{ oldText: 'remove ', newText: '', replaceAll: false }] });

    const validClear = EditDocInput.parse({ contentMd: '' });
    expect(validClear).toEqual({ contentMd: '' });

    expect(EditDocToolInput.parse({ doc: 'DOC-1', edits: [{ oldText: 'a', newText: 'b' }], idempotencyKey: 'k1' }).doc).toBe('DOC-1');
    expect(ChatDocEditInput.parse({ ref: 'DOC-2', contentMd: '# New' })).toEqual({ ref: 'DOC-2', contentMd: '# New' });

    const response = { id: DOC_ID, ref: 'DOC-1', operationId: OP_ID, status: 'queued' };
    expect(EditDocResponse.parse(response)).toEqual(response);
    expect(EditDocToolOutput.parse({ ...response, replayed: false, trace_id: TRACE_ID })).toEqual({ ...response, replayed: false, trace_id: TRACE_ID });

    const missing = EditDocInput.safeParse({});
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.path).toEqual(['edits']);

    const conflicting = EditDocInput.safeParse({ edits: [{ oldText: 'a', newText: 'b' }], contentMd: 'c' });
    expect(conflicting.success).toBe(false);
    expect(conflicting.error?.issues[0]?.path).toEqual(['edits']);

    expect(EditDocToolInput.safeParse({ doc: 'DOC-1', idempotencyKey: 'k1' }).success).toBe(false);
    expect(ChatDocEditInput.safeParse({ ref: 'DOC-1', edits: [{ oldText: 'a', newText: 'b' }], contentMd: 'c' }).success).toBe(false);

    const noChange = EditDocInput.safeParse({ edits: [{ oldText: 'a\r\nb', newText: 'a\nb' }] });
    expect(noChange.success).toBe(false);
    expect(noChange.error?.issues[0]?.path).toEqual(['edits', 0, 'newText']);

    expect(EditDocInput.safeParse({ contentMd: 'a\u0000b' }).success).toBe(false);
    expect(EditDocInput.safeParse({ edits: [{ oldText: 'a\u0000', newText: 'b' }] }).success).toBe(false);
    expect(EditDocInput.safeParse({ edits: [{ oldText: 'a', newText: 'b\u0000' }] }).success).toBe(false);

    expect(EditDocInput.safeParse({ edits: [{ oldText: 'a'.repeat(DOC_MAX_BYTES + 1), newText: 'b' }] }).success).toBe(false);
    expect(EditDocInput.safeParse({ edits: [{ oldText: 'a', newText: 'b'.repeat(DOC_MAX_BYTES + 1) }] }).success).toBe(false);
    expect(EditDocInput.safeParse({ edits: Array.from({ length: DOC_EDIT_ITEMS_MAX + 1 }, (_, i) => ({ oldText: String(i), newText: 'x' })) }).success).toBe(false);
  });

  it('[contracts:doc-edit] toDocEditPayload normalizes CRLF/NFC and builds valid DocEditPayload', () => {
    const replacePayload = toDocEditPayload(EditDocInput.parse({ edits: [{ oldText: 'café\r\nline 2', newText: 'new\r\ntext' }] }));
    expect(DocEditPayload.parse(replacePayload)).toEqual({
      mode: 'replace_text',
      edits: [{ oldText: `${normalizeDocText('caf\u0065\u0301')}\nline 2`, newText: 'new\ntext', replaceAll: false }],
    });

    const fullPayload = toDocEditPayload(EditDocInput.parse({ contentMd: 'a\r\nb' }));
    expect(DocEditPayload.parse(fullPayload)).toEqual({ mode: 'replace_doc', contentMd: 'a\nb' });
  });

  it('[contracts:doc-edit] applyDocMarkdownEdit replaces, deletes, chains sequential edits, preserves $& literals and rejects ambiguity or overflow', () => {
    const initial = '# Section 1\n\nOld sentence in section 1.\n\nPassage to remove.\n\n# Section 2\n\nSection 2 intact.';

    expect(
      applyDocMarkdownEdit(initial, {
        mode: 'replace_text',
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'A new sentence with $& and literal $1.', replaceAll: false },
          { oldText: '\n\nPassage to remove.', newText: '', replaceAll: false },
        ],
      }),
    ).toEqual({
      ok: true,
      markdown: '# Section 1\n\nA new sentence with $& and literal $1.\n\n# Section 2\n\nSection 2 intact.',
    });

    expect(
      applyDocMarkdownEdit('foo bar foo baz foo', {
        mode: 'replace_text',
        edits: [{ oldText: 'foo', newText: 'qux', replaceAll: true }],
      }),
    ).toEqual({ ok: true, markdown: 'qux bar qux baz qux' });

    expect(
      applyDocMarkdownEdit('alpha beta', {
        mode: 'replace_text',
        edits: [
          { oldText: 'alpha', newText: 'gamma', replaceAll: false },
          { oldText: 'gamma beta', newText: 'delta', replaceAll: false },
        ],
      }),
    ).toEqual({ ok: true, markdown: 'delta' });

    expect(
      applyDocMarkdownEdit(initial, {
        mode: 'replace_text',
        edits: [{ oldText: 'nonexistent', newText: 'x', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'text_not_found', editIndex: 0 });

    expect(
      applyDocMarkdownEdit('repeated here and repeated there', {
        mode: 'replace_text',
        edits: [{ oldText: 'repeated', newText: 'unique', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'ambiguous_match', editIndex: 0 });

    expect(
      applyDocMarkdownEdit(`y${'x'.repeat(DOC_MAX_BYTES - 2)}`, {
        mode: 'replace_text',
        edits: [{ oldText: 'y', newText: 'abcd', replaceAll: false }],
      }),
    ).toEqual({ ok: false, code: 'too_big', editIndex: 0 });

    expect(
      applyDocMarkdownEdit('ok', {
        mode: 'replace_doc',
        contentMd: 'x'.repeat(DOC_MAX_BYTES + 1),
      }),
    ).toEqual({ ok: false, code: 'too_big' });

    expect(
      applyDocMarkdownEdit('anything', {
        mode: 'replace_doc',
        contentMd: '',
      }),
    ).toEqual({ ok: true, markdown: '' });
  });
});

describe('[contracts:doc-edit] size of the stored edit', () => {
  it('[contracts:doc-edit] docEditPayloadFits measures the stored JSON, escapes included, against the 2 MiB of the database', () => {
    expect(DOC_EDIT_PAYLOAD_MAX_BYTES).toBe(2 * DOC_MAX_BYTES);
    expect(docEditPayloadFits({ mode: 'replace_doc', contentMd: 'x'.repeat(DOC_MAX_BYTES) })).toBe(true);
    expect(docEditPayloadFits({ mode: 'replace_doc', contentMd: '\n'.repeat(DOC_MAX_BYTES) })).toBe(false);
    const half = DOC_MAX_BYTES / 2;
    expect(docEditPayloadFits({ mode: 'replace_text', edits: [{ oldText: 'a'.repeat(half), newText: 'b'.repeat(half), replaceAll: false }] })).toBe(true);
    expect(docEditPayloadFits({ mode: 'replace_text', edits: [{ oldText: 'a'.repeat(DOC_MAX_BYTES), newText: 'b'.repeat(DOC_MAX_BYTES), replaceAll: false }] })).toBe(false);
  });
});

import type {
  Attachment,
  DocDetail,
  DocSummary,
  FilterGroup,
  ObsidianImport,
  SpaceNode,
  TaskDependency,
  TaskDetail,
  TaskLinkTarget,
} from '#lib/domain';
import { newCondition, newGroup } from '#lib/filter';
import { excerptOf, countWords } from '#lib/workspace';

import {
  NOW,
  claudeCode,
  codex,
  sampleDetailRich,
  sampleFields,
  sampleSpaces,
  sampleTags,
  statusDoing,
  statusDone,
  statusReview,
  statusTodo,
  you,
} from './tasks';

function sketch(label: string, bars: number): string {
  const rows = Array.from({ length: bars }, (_, index) => {
    const width = 60 + ((index * 37) % 120);
    return `<rect x="16" y="${String(44 + index * 20)}" width="${String(width)}" height="8" rx="2" fill="#c9ced6"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect width="240" height="160" fill="#f3f4f7"/><rect x="0" y="0" width="240" height="28" fill="#dfe3ea"/><circle cx="14" cy="14" r="4" fill="#9aa3b2"/><text x="28" y="18" font-family="sans-serif" font-size="10" fill="#4b5563">${label}</text>${rows}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const SAMPLE_PDF =
  'data:application/pdf;base64,JVBERi0xLjEKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iagozIDAgb2JqPDwvVHlwZS9QYWdlL1BhcmVudCAyIDAgUi9NZWRpYUJveFswIDAgMzAwIDE4MF0vQ29udGVudHMgNCAwIFIvUmVzb3VyY2VzPDwvRm9udDw8L0YxIDUgMCBSPj4+Pj4+ZW5kb2JqCjQgMCBvYmo8PC9MZW5ndGggNzU+PnN0cmVhbQpCVCAvRjEgMTYgVGYgMjQgMTIwIFRkIChNaW51dGVzLCBhcmNoaXRlY3R1cmUgbWVldGluZykgVGogMCAtMjQgVGQgKDIwMjYtMTAtMjcpIFRqIEVUCmVuZHN0cmVhbSBlbmRvYmoKNSAwIG9iajw8L1R5cGUvRm9udC9TdWJ0eXBlL1R5cGUxL0Jhc2VGb250L0hlbHZldGljYT4+ZW5kb2JqCnRyYWlsZXI8PC9Sb290IDEgMCBSL1NpemUgNj4+CiUlRU9GCg==';

function attachment(partial: Partial<Attachment> & Pick<Attachment, 'id' | 'name' | 'mime' | 'sizeBytes'>): Attachment {
  return {
    status: 'ready',
    progress: 100,
    error: null,
    uploadedBy: you,
    at: '2026-10-27T09:40:00-03:00',
    previewUrl: null,
    ...partial,
  };
}

export const attachmentImage = attachment({
  id: 'an-1',
  name: 'revision-conflict.png',
  mime: 'image/png',
  sizeBytes: 284_000,
  previewUrl: sketch('Revision conflict', 6),
});

export const attachmentPdf = attachment({
  id: 'an-2',
  name: 'Architecture meeting minutes.pdf',
  mime: 'application/pdf',
  sizeBytes: 412_000,
  uploadedBy: claudeCode,
  at: '2026-10-26T17:10:00-03:00',
  previewUrl: SAMPLE_PDF,
});

export const attachmentCsv = attachment({
  id: 'an-3',
  name: 'quota-usage.csv',
  mime: 'text/csv',
  sizeBytes: 18_400,
  at: '2026-10-25T11:02:00-03:00',
});

export const attachmentZip = attachment({
  id: 'an-4',
  name: 'backup-2026-10-26.zip',
  mime: 'application/zip',
  sizeBytes: 8_600_000,
  uploadedBy: codex,
  at: '2026-10-26T23:50:00-03:00',
});

export const attachmentUploading = attachment({
  id: 'an-5',
  name: 'trace-do-mcp.json',
  mime: 'application/json',
  sizeBytes: 3_200_000,
  status: 'uploading',
  progress: 62,
});

export const attachmentFailed = attachment({
  id: 'an-6',
  name: 'session-recording.mov',
  mime: 'video/quicktime',
  sizeBytes: 21_000_000,
  status: 'failed',
  progress: 41,
  error: 'The connection dropped during the upload.',
});

export const sampleAttachments: Attachment[] = [attachmentImage, attachmentPdf, attachmentCsv, attachmentZip];

const where = 'Physalis › v0.0 › Backend';

function target(ref: string, title: string, status: TaskLinkTarget['status'], location = where): TaskLinkTarget {
  return { ref, title, status, location };
}

export const sampleDependencies: TaskDependency[] = [
  { id: 'd-1', kind: 'blocked-by', task: target('TASK-104', 'Transactional quota of the creation session', statusTodo) },
  { id: 'd-2', kind: 'blocked-by', task: target('TASK-121', 'Lexical search without accents (unaccent)', statusReview) },
  { id: 'd-3', kind: 'blocks', task: target('TASK-131', 'Document the expected revision in the contract', statusTodo) },
  { id: 'd-4', kind: 'related', task: target('TASK-097', 'Read the Obsidian vault and import the project notes', statusDone) },
];

export const dependencyCandidates: TaskLinkTarget[] = [
  target('TASK-104', 'Transactional quota of the creation session', statusTodo),
  target('TASK-121', 'Lexical search without accents (unaccent)', statusReview),
  target('TASK-131', 'Document the expected revision in the contract', statusTodo),
  target('TASK-097', 'Read the Obsidian vault and import the project notes', statusDone),
  target('TASK-107', 'Daily backup with tested restore', statusDoing),
  target('TASK-112', 'Stable source of tasks imported from Obsidian', statusTodo),
  target('TASK-135', 'Hybrid search: weights between lexical and vector', statusDoing, 'Physalis › Research › Brain and search'),
  target('TASK-140', 'Slack integrations screen', statusTodo, 'Physalis › Loose ideas'),
];

export const sampleDetailAttachments: TaskDetail = {
  ...sampleDetailRich,
  attachments: sampleAttachments,
};

export const sampleDetailUploading: TaskDetail = {
  ...sampleDetailRich,
  attachments: [attachmentUploading, attachmentFailed, attachmentImage],
};

export const sampleDetailDependencies: TaskDetail = {
  ...sampleDetailRich,
  dependencies: [sampleDependencies[2], sampleDependencies[3]].flatMap((item) => item ?? []),
  blocking: 1,
};

export const sampleDetailBlocked: TaskDetail = {
  ...sampleDetailRich,
  dependencies: sampleDependencies,
  blockedBy: 2,
  blocking: 1,
};

const FIELD_AREA = sampleFields[0]?.id ?? 'field-area';

export const sampleAdvancedFilter: FilterGroup = newGroup('and', [
  { ...newCondition('status-group', sampleFields), operator: 'not-in', value: ['closed'] },
  newGroup('or', [
    { ...newCondition('priority', sampleFields), operator: 'in', value: ['urgent', 'high'] },
    { ...newCondition('due', sampleFields), operator: 'overdue', value: null },
  ]),
  newGroup('or', [
    { ...newCondition('assignee', sampleFields), operator: 'empty', value: null },
    { ...newCondition(`field:${FIELD_AREA}`, sampleFields), operator: 'in', value: ['area-backend'] },
  ]),
]);

export const aiFilterPhrase = 'urgent or overdue tasks that nobody picked up';

export const sampleAiFilter: FilterGroup = newGroup('and', [
  newGroup('or', [
    { ...newCondition('priority', sampleFields), operator: 'in', value: ['urgent'] },
    { ...newCondition('due', sampleFields), operator: 'overdue', value: null },
  ]),
  { ...newCondition('assignee', sampleFields), operator: 'empty', value: null },
]);

export const filterTags = sampleTags;

const placeBackend = [
  { id: 'sp-js', name: 'Physalis', kind: 'space' as const },
  { id: 'f-v00', name: 'v0.0', kind: 'folder' as const },
];

const decisionsMd = `This doc gathers what we decided about Brain search before turning on the chat. It is the source for the plan of task TASK-135.

## Why hybrid

Lexical search finds the exact term (a ref, a function name) but misses the meaning. Vector search finds the meaning but gets the exact term wrong. Together, they cover the two questions we ask most:

- "Where did we talk about the session _quota_?" asks for the meaning.
- "Show TASK-104" asks for the exact term.

> None of the chat answers goes out without citing where it came from. Search is what guarantees that.

## Initial weights

| Signal | Weight | Observation |
| --- | --- | --- |
| Lexical (\`tsv\`) | 0.55 | Ref and title count for more than the description |
| Vector (\`embedding\`) | 0.35 | Only passages published in the current generation |
| Recency | 0.10 | Breaks ties, doesn't decide |

## How to measure

1. Run the golden set every time the chunker changes.
2. Compare p95 latency before and after.
3. Reject the change if the hit rate drops more than 2 points.

\`\`\`ts
// final score of a passage
const score = 0.55 * lexical + 0.35 * vector + 0.1 * recency;
\`\`\`

## Open items

- [x] Define the citation format (ref, revision, passage)
- [x] Choose the embeddings model
- [ ] Measure p95 with 10k items (TASK-135)
- [ ] Decide whether the reranker goes in (only with a measured need)
`;

const meetingMd = `Attendees: John, Claude Code.

## Decisions

- The collaboration server keeps state in memory, with a size limit per doc.
- Agent writes go in only by appending content, at first.

## Next steps

1. Technical proof of the editor.
2. Close the attachments contract.
`;

const rendered = (md: string) => excerptOf(md, 180);

function doc(partial: Partial<DocDetail> & Pick<DocDetail, 'id' | 'title' | 'contentMd'>): DocDetail {
  return {
    location: placeBackend,
    excerpt: rendered(partial.contentMd),
    updatedAt: '2026-10-27T11:20:00-03:00',
    updatedBy: you,
    editors: [],
    source: null,
    wordCount: countWords(partial.contentMd),
    createdBy: you,
    createdAt: '2026-10-20T10:00:00-03:00',
    tags: [],
    attachments: [],
    ...partial,
  };
}

export const sampleDoc: DocDetail = doc({
  id: 'doc-search',
  title: 'Hybrid search: decisions',
  contentMd: decisionsMd,
  tags: [sampleTags[0], sampleTags[8]].flatMap((tag) => tag ?? []),
  attachments: [attachmentPdf],
  editors: [{ actor: you, since: '2026-10-27T14:20:00-03:00' }],
});

export const sampleDocAgentEditing: DocDetail = {
  ...sampleDoc,
  editors: [
    { actor: you, since: '2026-10-27T14:20:00-03:00' },
    { actor: claudeCode, since: '2026-10-27T14:27:00-03:00' },
  ],
  updatedBy: claudeCode,
  updatedAt: '2026-10-27T14:28:00-03:00',
};

export const sampleDocImported: DocDetail = doc({
  id: 'doc-meeting',
  title: 'Architecture meeting of Oct 27, 2026',
  contentMd: meetingMd,
  source: {
    system: 'obsidian',
    vault: 'Personal vault',
    path: 'Meetings/2026-10-27 Architecture.md',
    importedAt: '2026-10-26T21:14:00-03:00',
  },
  createdBy: claudeCode,
  updatedBy: claudeCode,
});

export const sampleDocEmpty: DocDetail = doc({
  id: 'doc-new',
  title: 'Untitled',
  contentMd: '',
  updatedAt: NOW,
  excerpt: '',
});

export const sampleDocs: DocSummary[] = [
  sampleDoc,
  sampleDocImported,
  doc({
    id: 'doc-mcp',
    title: 'MCP server guide',
    contentMd: 'How an agent connects, reads, and writes with the permissions of a connection. Each write carries the expected revision and a repetition key.',
    updatedAt: '2026-10-25T16:05:00-03:00',
    updatedBy: codex,
    editors: [{ actor: codex, since: '2026-10-27T14:25:00-03:00' }],
  }),
  doc({
    id: 'doc-backup',
    title: 'Backup and restore',
    contentMd: 'Daily backup with tested restore. The completion criterion of v0.0 depends on a successful restore.',
    updatedAt: '2026-10-22T09:00:00-03:00',
    source: {
      system: 'obsidian',
      vault: 'Personal vault',
      path: 'Projects/Physalis/Operations/Backup.md',
      importedAt: '2026-10-26T21:14:00-03:00',
    },
  }),
  doc({ id: 'doc-empty', title: 'Ideas for the integrations screen', contentMd: '', updatedAt: '2026-10-21T18:40:00-03:00', excerpt: '' }),
];

export const sampleSpacesWithDocs: SpaceNode[] = sampleSpaces.map((space) =>
  space.id === 'sp-js'
    ? {
        ...space,
        docs: [{ id: 'doc-view', title: 'Product vision' }],
        folders: space.folders.map((folder) =>
          folder.id === 'f-v00'
            ? {
                ...folder,
                docs: [
                  { id: 'doc-search', title: 'Hybrid search: decisions' },
                  { id: 'doc-mcp', title: 'MCP server guide' },
                ],
                lists: folder.lists.map((list) =>
                  list.id === 'l-backend' ? { ...list, docs: [{ id: 'doc-backup', title: 'Backup and restore' }] } : list,
                ),
              }
            : folder,
        ),
      }
    : space,
);

const imported = (n: number, partial: Partial<ObsidianImport['notes'][number]> & { title: string; vaultPath: string }): ObsidianImport['notes'][number] => ({
  id: `n-${String(n)}`,
  kind: 'doc',
  status: 'imported',
  targetId: `doc-${String(n)}`,
  location: 'Physalis › Research',
  tags: [],
  unresolvedLinks: 0,
  error: null,
  ...partial,
});

const importedNotes: ObsidianImport['notes'] = [
  imported(1, { title: 'Hybrid search: decisions', vaultPath: 'Projects/Physalis/Hybrid search.md', tags: ['brain', 'search'], targetId: 'doc-search' }),
  imported(2, { title: 'Architecture meeting of Oct 27, 2026', vaultPath: 'Meetings/2026-10-27 Architecture.md', targetId: 'doc-meeting', unresolvedLinks: 1 }),
  imported(3, {
    title: 'Fix the revision conflict in update_task',
    vaultPath: 'Projects/Physalis/Open items.md',
    kind: 'task',
    targetId: 'TASK-118',
    location: 'Physalis › v0.0 › Backend',
    tags: ['mcp'],
  }),
  imported(4, { title: 'Backup and restore', vaultPath: 'Projects/Physalis/Operations/Backup.md', targetId: 'doc-backup', unresolvedLinks: 2 }),
  imported(5, { title: 'Readings on CRDT', vaultPath: 'Studies/Distributed systems/CRDT.md', tags: ['yjs'], location: 'Personal' }),
  imported(6, { title: 'Recipes of the week', vaultPath: 'Home/Kitchen/Recipes of the week.md', location: 'Personal › Home' }),
];

const failedNotes: ObsidianImport['notes'] = [
  {
    id: 'n-7',
    title: 'Notes from the Postgres course',
    vaultPath: 'Studies/Databases/Postgres 18.md',
    kind: 'doc',
    status: 'failed',
    targetId: null,
    location: null,
    tags: ['postgres'],
    unresolvedLinks: 0,
    error: 'The note is over the 1 MB limit per doc.',
  },
  {
    id: 'n-8',
    title: 'October journal',
    vaultPath: 'Journal/2026-10.md',
    kind: 'doc',
    status: 'failed',
    targetId: null,
    location: null,
    tags: [],
    unresolvedLinks: 0,
    error: 'The frontmatter is not valid YAML (line 4).',
  },
];

export const sampleImportRunning: ObsidianImport = {
  vault: 'Personal vault',
  session: 'Obsidian import',
  agent: claudeCode,
  startedAt: '2026-10-27T14:12:00-03:00',
  finishedAt: null,
  total: 48,
  notes: importedNotes,
  unresolvedLinks: [
    { id: 'u-1', target: 'v1 plan', fromTitle: 'Architecture meeting of Oct 27, 2026', fromPath: 'Meetings/2026-10-27 Architecture.md', suggestion: 'v1 roadmap' },
  ],
};

export const sampleImportDone: ObsidianImport = {
  ...sampleImportRunning,
  startedAt: '2026-10-26T21:02:00-03:00',
  finishedAt: '2026-10-26T21:14:00-03:00',
  total: 6,
  notes: importedNotes,
  unresolvedLinks: [
    { id: 'u-1', target: 'v1 plan', fromTitle: 'Architecture meeting of Oct 27, 2026', fromPath: 'Meetings/2026-10-27 Architecture.md', suggestion: 'v1 roadmap' },
    { id: 'u-2', target: 'Restore checklist', fromTitle: 'Backup and restore', fromPath: 'Projects/Physalis/Operations/Backup.md', suggestion: null },
    { id: 'u-3', target: 'Restore test 2026-10', fromTitle: 'Backup and restore', fromPath: 'Projects/Physalis/Operations/Backup.md', suggestion: null },
  ],
};

export const sampleImportWithFailures: ObsidianImport = {
  ...sampleImportDone,
  total: 8,
  notes: [...importedNotes, ...failedNotes],
};

export const aiDescription = `Today \`update_task\` overwrites when two writes arrive back to back. Whoever wrote first loses the change without warning.

**What to do**

- Compare the expected revision with the current revision before saving.
- Return the conflict with what changed and who changed it.
- Cover it with a test of two back-to-back writes.

**Done when** the agent receives the conflict and no change is lost.`;

export const aiSubtasks = [
  'Record the expected revision on every write',
  'Return the conflict with who changed what',
  'Test two writes in a row',
  'Document the conflict in the MCP contract',
];

export const aiBasis = ['the title', '3 subtasks', 'the comments'];

export const sampleSpacesWithLocalOnly: SpaceNode[] = [
  ...sampleSpacesWithDocs,
  {
    id: 'sp-journal',
    name: 'Journal',
    folders: [{ id: 'f-health', name: 'Health', lists: [{ id: 'l-appointments', name: 'Appointments', openCount: 1 }] }],
    lists: [],
    docs: [{ id: 'doc-notes', title: 'Weekly notes' }],
  },
];

export const sampleLocalOnlySpaceIds: readonly string[] = ['sp-journal'];

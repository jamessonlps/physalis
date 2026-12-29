import type { ItemSource, ObsidianImport, PullRequestState } from '@physalis/ui';

import type { ArchivedDocRecord, AttachmentRecord, DocLinkRecord, DocRecord, GithubRecord, LinkRecord, PullRequestRecord, TrashedDocRecord } from '../engine/types';

const YOU = 'a-you';
const CLAUDE = 'a-claude';
const CODEX = 'a-codex';

const MINUTE = 60_000;
const VAULT = 'Personal vault';

const ago = (now: Date, minutes: number): string => new Date(now.getTime() - minutes * MINUTE).toISOString();

const SEARCH_MD = `This doc gathers what we decided about Brain search before turning on the chat. It is the source for task TASK-135.

## Why hybrid

Lexical search finds the exact term (a ref, a function name) but misses the meaning. Vector search finds the meaning but gets the exact term wrong. Together, they cover the two questions we ask most:

- "Where did we talk about the session _quota_?" asks for the meaning.
- "Show TASK-104" asks for the exact term.

> No chat answer goes out without citing where it came from. Search is what guarantees it.

## Initial weights

| Signal | Weight | Observation |
| --- | --- | --- |
| Lexical (\`tsv\`) | 0.55 | Ref and title count more than the description |
| Vector (\`embedding\`) | 0.35 | Only passages published in the current generation |
| Recency | 0.10 | Breaks ties, doesn't decide |

## How to measure

1. Run the golden set every time the chunker changes.
2. Compare the p95 latency before and after.
3. Reject the change if the hit rate drops more than 2 points.

\`\`\`ts
// final score of a passage
const score = 0.55 * lexical + 0.35 * vector + 0.1 * recency;
\`\`\`

## Open items

- [x] Define the citation format (ref, revision, passage)
- [x] Choose the embeddings model
- [ ] Measure the p95 with 10k items (TASK-130)
- [ ] Decide whether the reranker goes in (only with a measured need)
`;

const VISION_MD = `Physalis is the place where you and the agents work in the same notebook. Tasks are organized like in ClickUp; the Brain reads everything and always answers with the source.

## What matters

- **Daily use for hours.** The interface is calm and dense, not a marketing dashboard.
- **Who did what.** People and agents always show, and nothing is overwritten silently.
- **Source always in sight.** Every answer cites the ref, the revision and the passage.

## Out of scope for now

Gantt, time tracking, automations and voice input.
`;

const MCP_MD = `How an agent connects, reads and writes with the permissions of a connection.

## Flow

1. You create a connection, with the permissions, the places and the expiration.
2. The agent calls the read and write tools inside the places of the connection.
3. Every write carries the expected revision and a repeat key.
4. Writes are grouped into work periods, which you can undo.

## Errors the agent receives

| Situation | What happens |
| --- | --- |
| Revision different from the current one | Conflict, nothing is saved |
| Permission the connection doesn't have | The write is refused |
| Connection revoked or expired | Access is refused |
`;

const BACKUP_MD = `Daily backup with tested restore. The completion criterion of v0.0 depends on a successful restore.

## Routine

- Full Postgres backup every night.
- Test restore once a week, in another database.
- Alert if the backup is more than 26 hours old.

See TASK-107 for the follow-up.
`;

const REFORM_MD = `## Order

1. Paint the wall (washable paint, light shade).
2. Install the shelves.
3. Assemble the desk and the ergonomic chair.

## Budgets

- Carpentry: waiting for a second proposal.
- Chair: compare three models.
`;

const CRDT_MD = `A CRDT lets two people edit the same text at the same time without a server deciding who wins: the edits merge.

## Why Yjs

- It works offline and syncs later.
- The state is compact and can be stored as binary.
- It has a ready integration with block editors.
`;

const MEETING_MD = `## Decisions

- The collaboration server keeps the state in memory, with a size limit per doc.
- Agent writes come in only by appending content, at first.

## Next steps

1. Technical proof of the editor.
2. Close the attachments contract.
`;

function source(now: Date, path: string, minutesAgo: number): ItemSource {
  return { system: 'obsidian', vault: VAULT, path, importedAt: ago(now, minutesAgo) };
}

function doc(
  now: Date,
  partial: Pick<DocRecord, 'id' | 'title' | 'location' | 'contentMd'> & Partial<DocRecord> & { minutesAgo: number },
): DocRecord {
  const { minutesAgo, ...rest } = partial;
  return {
    position: 0,
    createdBy: YOU,
    createdAt: ago(now, minutesAgo + 2000),
    updatedBy: YOU,
    updatedAt: ago(now, minutesAgo),
    editors: [],
    source: null,
    tagIds: [],
    ...rest,
  };
}

export function createDocs(now: Date): DocRecord[] {
  const records = seedDocs(now);
  const alphabetical = [...records].sort((a, b) => a.title.localeCompare(b.title, 'en'));
  return records.map((record) => ({ ...record, position: alphabetical.indexOf(record) }));
}

function seedDocs(now: Date): DocRecord[] {
  return [
    doc(now, {
      id: 'doc-view',
      title: 'Product vision',
      location: { kind: 'space', id: 'sp-physalis' },
      contentMd: VISION_MD,
      minutesAgo: 60 * 24 * 6,
    }),
    doc(now, {
      id: 'doc-search',
      title: 'Hybrid search: decisions',
      location: { kind: 'folder', id: 'f-research' },
      contentMd: SEARCH_MD,
      minutesAgo: 95,
      createdBy: CLAUDE,
      updatedBy: CLAUDE,
      tagIds: ['tag-research', 'tag-backend'],
      source: source(now, 'Projects/Physalis/Hybrid search.md', 60 * 20),
    }),
    doc(now, {
      id: 'doc-meeting',
      title: 'Architecture meeting',
      location: { kind: 'folder', id: 'f-research' },
      contentMd: MEETING_MD,
      minutesAgo: 60 * 20,
      createdBy: CLAUDE,
      updatedBy: CLAUDE,
      source: source(now, 'Meetings/Architecture.md', 60 * 20),
    }),
    doc(now, {
      id: 'doc-mcp',
      title: 'MCP server guide',
      location: { kind: 'folder', id: 'f-v00' },
      contentMd: MCP_MD,
      minutesAgo: 6,
      createdBy: CODEX,
      updatedBy: CODEX,
      editors: [{ actorId: CODEX, since: ago(now, 6) }],
    }),
    doc(now, {
      id: 'doc-backup',
      title: 'Backup and restore',
      location: { kind: 'list', id: 'backend' },
      contentMd: BACKUP_MD,
      minutesAgo: 60 * 30,
      source: source(now, 'Projects/Physalis/Operations/Backup.md', 60 * 20),
      tagIds: ['tag-infra'],
    }),
    doc(now, {
      id: 'doc-ideas-integrations',
      title: 'Ideas for integrations',
      location: { kind: 'list', id: 'ideas' },
      contentMd: '',
      minutesAgo: 60 * 24 * 3,
    }),
    doc(now, {
      id: 'doc-renovation',
      title: 'Office renovation plan',
      location: { kind: 'folder', id: 'f-home' },
      contentMd: REFORM_MD,
      minutesAgo: 60 * 24 * 2,
      source: source(now, 'Home/Renovation/Plan.md', 60 * 20),
    }),
    doc(now, {
      id: 'doc-crdt',
      title: 'Notes on CRDT',
      location: { kind: 'folder', id: 'f-studies' },
      contentMd: CRDT_MD,
      minutesAgo: 60 * 24 * 5,
      source: source(now, 'Studies/Distributed systems/CRDT.md', 60 * 20),
      tagIds: ['tag-research'],
    }),
    doc(now, {
      id: 'doc-raft',
      title: 'Reading the Raft paper',
      location: { kind: 'folder', id: 'f-distributed' },
      contentMd: 'Consensus by elected leader, with terms and a replicated log.',
      minutesAgo: 60 * 24 * 6,
    }),
    doc(now, {
      id: 'doc-notes',
      title: 'Weekly notes',
      location: { kind: 'folder', id: 'f-health' },
      contentMd: 'What changed in the routine and what to take to the next appointment.',
      minutesAgo: 60 * 30,
    }),
  ];
}

export function createArchivedDocs(now: Date): ArchivedDocRecord[] {
  return [
    {
      doc: doc(now, {
        id: 'DOC-31',
        title: 'Draft of the partnership contract',
        location: { kind: 'space', id: 'sp-physalis' },
        contentMd: 'First version of the partnership clauses, not yet reviewed.',
        position: 100,
        minutesAgo: 60 * 24 * 4,
      }),
      archivedAt: ago(now, 60 * 5),
      archivedBy: YOU,
    },
    {
      doc: doc(now, {
        id: 'DOC-32',
        title: 'Notes from the import session',
        location: { kind: 'list', id: 'backend' },
        contentMd: 'Summary of what the agent read from the vault.',
        position: 100,
        minutesAgo: 60 * 24,
        createdBy: CODEX,
        updatedBy: CODEX,
      }),
      archivedAt: ago(now, 60 * 30),
      archivedBy: CODEX,
    },
  ];
}

export function createTrashedDocs(now: Date): TrashedDocRecord[] {
  return [
    {
      doc: doc(now, {
        id: 'DOC-33',
        title: 'Old script draft',
        location: { kind: 'space', id: 'sp-physalis' },
        contentMd: 'Loose ideas that became the current script.',
        position: 101,
        minutesAgo: 60 * 24 * 9,
      }),
      deletedAt: ago(now, 60 * 24 * 2),
      deletedBy: YOU,
      archived: null,
    },
  ];
}

const SKETCH =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect width="240" height="160" fill="#f3f4f7"/><rect width="240" height="28" fill="#dfe3ea"/><circle cx="14" cy="14" r="4" fill="#9aa3b2"/><text x="28" y="18" font-family="sans-serif" font-size="10" fill="#4b5563">Revision conflict</text><rect x="16" y="44" width="150" height="8" rx="2" fill="#c9ced6"/><rect x="16" y="64" width="110" height="8" rx="2" fill="#c9ced6"/><rect x="16" y="84" width="170" height="8" rx="2" fill="#c9ced6"/><rect x="16" y="104" width="90" height="8" rx="2" fill="#c9ced6"/></svg>',
  );

const MINI_PDF =
  'data:application/pdf;base64,JVBERi0xLjEKMSAwIG9iajw8L1R5cGUvQ2F0YWxvZy9QYWdlcyAyIDAgUj4+ZW5kb2JqCjIgMCBvYmo8PC9UeXBlL1BhZ2VzL0tpZHNbMyAwIFJdL0NvdW50IDE+PmVuZG9iagozIDAgb2JqPDwvVHlwZS9QYWdlL1BhcmVudCAyIDAgUi9NZWRpYUJveFswIDAgMzAwIDE4MF0vQ29udGVudHMgNCAwIFIvUmVzb3VyY2VzPDwvRm9udDw8L0YxIDUgMCBSPj4+Pj4+ZW5kb2JqCjQgMCBvYmo8PC9MZW5ndGggNzU+PnN0cmVhbQpCVCAvRjEgMTYgVGYgMjQgMTIwIFRkIChNaW51dGVzLCBhcmNoaXRlY3R1cmUgbWVldGluZykgVGogMCAtMjQgVGQgKDIwMjYtMTAtMjcpIFRqIEVUCmVuZHN0cmVhbSBlbmRvYmoKNSAwIG9iajw8L1R5cGUvRm9udC9TdWJ0eXBlL1R5cGUxL0Jhc2VGb250L0hlbHZldGljYT4+ZW5kb2JqCnRyYWlsZXI8PC9Sb290IDEgMCBSL1NpemUgNj4+CiUlRU9GCg==';

export function createAttachments(now: Date): AttachmentRecord[] {
  return [
    {
      id: 'anx-1',
      owner: { kind: 'task', id: 't-118' },
      name: 'revision-conflict.png',
      mime: 'image/png',
      sizeBytes: 284_000,
      status: 'ready',
      progress: 100,
      error: null,
      uploadedBy: YOU,
      at: ago(now, 50),
      previewUrl: SKETCH,
    },
    {
      id: 'anx-2',
      owner: { kind: 'task', id: 't-118' },
      name: 'Architecture meeting minutes.pdf',
      mime: 'application/pdf',
      sizeBytes: 412_000,
      status: 'ready',
      progress: 100,
      error: null,
      uploadedBy: CLAUDE,
      at: ago(now, 60 * 20),
      previewUrl: MINI_PDF,
    },
    {
      id: 'anx-3',
      owner: { kind: 'task', id: 't-104' },
      name: 'quota-usage.csv',
      mime: 'text/csv',
      sizeBytes: 18_400,
      status: 'ready',
      progress: 100,
      error: null,
      uploadedBy: CODEX,
      at: ago(now, 60 * 5),
      previewUrl: null,
    },
    {
      id: 'anx-4',
      owner: { kind: 'doc', id: 'doc-search' },
      name: 'Architecture meeting minutes.pdf',
      mime: 'application/pdf',
      sizeBytes: 412_000,
      status: 'ready',
      progress: 100,
      error: null,
      uploadedBy: CLAUDE,
      at: ago(now, 60 * 20),
      previewUrl: MINI_PDF,
    },
  ];
}

export function createLinks(): LinkRecord[] {
  return [
    { id: 'lk-1', type: 'blocks', fromId: 't-102', toId: 't-103' },
    { id: 'lk-2', type: 'blocks', fromId: 't-103', toId: 't-104' },
    { id: 'lk-3', type: 'blocks', fromId: 't-108', toId: 't-104' },
    { id: 'lk-4', type: 'blocks', fromId: 't-104', toId: 't-107' },
    { id: 'lk-5', type: 'blocks', fromId: 't-106', toId: 't-130' },
    { id: 'lk-6', type: 'related', fromId: 't-112', toId: 't-126' },
    { id: 'lk-7', type: 'related', fromId: 't-135', toId: 't-129' },
  ];
}

export function createDocLinks(now: Date): DocLinkRecord[] {
  const link = (n: number, taskId: string, docId: string, minutesAgo: number): DocLinkRecord => ({
    id: `dl-${String(n)}`,
    taskId,
    docId,
    authorId: YOU,
    at: ago(now, minutesAgo),
  });
  return [
    link(1, 't-135', 'doc-meeting', 60 * 5),
    link(2, 't-135', 'doc-search', 60 * 4),
    link(3, 't-104', 'doc-view', 60 * 30),
    link(4, 't-104', 'doc-meeting', 60 * 29),
    link(5, 't-104', 'doc-mcp', 60 * 28),
    link(6, 't-104', 'doc-backup', 60 * 27),
    link(7, 't-104', 'doc-renovation', 60 * 26),
    link(8, 't-104', 'doc-crdt', 60 * 25),
    link(9, 't-104', 'doc-raft', 60 * 24),
  ];
}

export function createObsidianImport(now: Date): ObsidianImport {
  const startedAt = ago(now, 60 * 20 + 12);
  return {
    vault: VAULT,
    session: 'Obsidian import',
    agent: { id: CLAUDE, name: 'Claude Code', kind: 'agent' },
    startedAt,
    finishedAt: ago(now, 60 * 20),
    total: 8,
    notes: [
      {
        id: 'n-1',
        title: 'Hybrid search: decisions',
        vaultPath: 'Projects/Physalis/Hybrid search.md',
        kind: 'doc',
        status: 'imported',
        targetId: 'doc-search',
        location: 'Physalis › Research',
        tags: ['brain', 'search'],
        unresolvedLinks: 0,
        error: null,
      },
      {
        id: 'n-2',
        title: 'Architecture meeting',
        vaultPath: 'Meetings/Architecture.md',
        kind: 'doc',
        status: 'imported',
        targetId: 'doc-meeting',
        location: 'Physalis › Research',
        tags: [],
        unresolvedLinks: 1,
        error: null,
      },
      {
        id: 'n-3',
        title: 'Stable source of tasks imported from Obsidian',
        vaultPath: 'Projects/Physalis/Open items.md',
        kind: 'task',
        status: 'imported',
        targetId: 'TASK-112',
        location: 'Physalis › v0.0 › Backend',
        tags: ['mcp'],
        unresolvedLinks: 0,
        error: null,
      },
      {
        id: 'n-4',
        title: 'Backup and restore',
        vaultPath: 'Projects/Physalis/Operations/Backup.md',
        kind: 'doc',
        status: 'imported',
        targetId: 'doc-backup',
        location: 'Physalis › v0.0 › Backend',
        tags: ['infra'],
        unresolvedLinks: 2,
        error: null,
      },
      {
        id: 'n-5',
        title: 'Office renovation plan',
        vaultPath: 'Home/Renovation/Plan.md',
        kind: 'doc',
        status: 'imported',
        targetId: 'doc-renovation',
        location: 'Personal › Home',
        tags: [],
        unresolvedLinks: 0,
        error: null,
      },
      {
        id: 'n-6',
        title: 'Notes on CRDT',
        vaultPath: 'Studies/Distributed systems/CRDT.md',
        kind: 'doc',
        status: 'imported',
        targetId: 'doc-crdt',
        location: 'Personal › Studies',
        tags: ['yjs'],
        unresolvedLinks: 0,
        error: null,
      },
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
    ],
    unresolvedLinks: [
      {
        id: 'u-1',
        target: 'v1 plan',
        fromTitle: 'Architecture meeting',
        fromPath: 'Meetings/Architecture.md',
        suggestion: 'Product vision',
      },
      {
        id: 'u-2',
        target: 'Restore checklist',
        fromTitle: 'Backup and restore',
        fromPath: 'Projects/Physalis/Operations/Backup.md',
        suggestion: null,
      },
      {
        id: 'u-3',
        target: 'Restore test 2026-10',
        fromTitle: 'Backup and restore',
        fromPath: 'Projects/Physalis/Operations/Backup.md',
        suggestion: null,
      },
    ],
  };
}

export function createPullRequests(now: Date): PullRequestRecord[] {
  const read = (n: number, taskId: string, ref: { owner: string; repo: string; number: number }, title: string, state: PullRequestState, author: string, minutesAgo: number): PullRequestRecord => ({
    id: `pr-${String(n)}`,
    taskId,
    ...ref,
    title,
    state,
    authorLogin: author,
    sync: 'ok',
    checkedAt: ago(now, 2),
    at: ago(now, minutesAgo),
  });
  return [
    read(1, 't-135', { owner: 'physalis', repo: 'app', number: 412 }, 'Hybrid search: RRF fusion with the layers', 'merged', 'octocat', 60 * 30),
    read(2, 't-135', { owner: 'physalis', repo: 'app', number: 431 }, 'Search: 0.5 cutoff in the semantic layer', 'open', 'octocat', 60 * 6),
    read(3, 't-135', { owner: 'physalis', repo: 'app', number: 433 }, 'Search: stable order on ties', 'draft', 'hubot', 60 * 2),
    read(4, 't-135', { owner: 'physalis', repo: 'app', number: 398 }, 'Lexical-only search (replaced by hybrid)', 'closed', 'octocat', 60 * 48),
    {
      id: 'pr-5',
      taskId: 't-104',
      owner: 'physalis',
      repo: 'app',
      number: 440,
      title: null,
      state: null,
      authorLogin: null,
      sync: 'no-access',
      checkedAt: ago(now, 10),
      at: ago(now, 60),
    },
  ];
}

export function createGithub(now: Date): GithubRecord {
  return { credential: { state: 'ok', login: 'octocat', setAt: ago(now, 60 * 24 * 7), checkedAt: ago(now, 2) }, secretsKeyMissing: false };
}

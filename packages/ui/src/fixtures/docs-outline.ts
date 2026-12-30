import { claudeCode, codex, geminiCli, you } from './tasks';
import type { Actor, DocNode, DocSummary, FolderNode, ItemSource, ListNode, PathSegment, SpaceNode } from '#lib/domain';

const work: PathSegment = { id: 'sp-work', name: 'Work', kind: 'space' };
const intake: PathSegment = { id: 'f-intake', name: 'Intake', kind: 'folder' };
const documents: PathSegment = { id: 'f-documents', name: 'Documents', kind: 'folder' };
const decisions: PathSegment = { id: 'f-decisions', name: 'Decisions', kind: 'folder' };
const reports: PathSegment = { id: 'f-reports', name: 'Reports', kind: 'folder' };
const platform: PathSegment = { id: 'f-platform', name: 'Platform', kind: 'folder' };
const incidents: PathSegment = { id: 'l-incidents', name: 'Incidents', kind: 'list' };
const personal: PathSegment = { id: 'sp-personal', name: 'Personal', kind: 'space' };
const readings: PathSegment = { id: 'f-readings', name: 'Readings', kind: 'folder' };
const homeLab: PathSegment = { id: 'f-home-lab', name: 'Home lab', kind: 'folder' };
const homeLabTasks: PathSegment = { id: 'l-home-lab', name: 'Tasks', kind: 'list' };
const agentKit: PathSegment = { id: 'f-agent-kit', name: 'Agent kit', kind: 'folder' };
const journal: PathSegment = { id: 'sp-journal', name: 'Journal', kind: 'space' };

const vaultNote = (path: string): ItemSource => ({ system: 'obsidian', vault: 'Personal vault', path, importedAt: '2026-10-20T21:14:00-03:00' });

interface DocInput {
  id: string;
  title: string;
  location: PathSegment[];
  excerpt: string;
  updatedAt: string;
  updatedBy: Actor;
  wordCount: number;
  source?: ItemSource;
  editing?: Actor;
}

function doc({ source, editing, ...input }: DocInput): DocSummary {
  return { ...input, source: source ?? null, editors: editing ? [{ actor: editing, since: '2026-10-27T14:20:00-03:00' }] : [] };
}

export const outlineDocs: DocSummary[] = [
  doc({
    id: 'doc-entry-rules',
    title: 'Product review: how a candidate enters the funnel and the position board once the profile is ready',
    location: [work, intake, documents],
    excerpt: 'What changes: today the system checks the stage of the card in the funnel. From now on it checks whether the career profile is complete, which removes two manual steps.',
    updatedAt: '2026-10-27T14:22:00-03:00',
    updatedBy: claudeCode,
    wordCount: 1228,
    editing: claudeCode,
  }),
  doc({
    id: 'doc-split-plan',
    title: 'Splitting leads from candidates: the plan in 8 steps',
    location: [work, intake, documents],
    excerpt: 'High-level explanation of the plan. The technical detail (field by field model, locks, migrations and diagnostic queries) lives in the technical design.',
    updatedAt: '2026-10-27T08:30:00-03:00',
    updatedBy: geminiCli,
    wordCount: 5351,
  }),
  doc({
    id: 'doc-sourcing-profile',
    title: 'Sourcing profile: technical design',
    location: [work, intake, documents],
    excerpt: 'Data model and first architecture of the module that keeps leads in prospecting apart from candidates in a process.',
    updatedAt: '2026-10-27T08:10:00-03:00',
    updatedBy: geminiCli,
    wordCount: 3483,
  }),
  doc({
    id: 'doc-interview-guide',
    title: 'Interview guide for the first call',
    location: [work, intake, documents],
    excerpt: 'What to ask, what to write down and when to stop. One page, to keep open during the call.',
    updatedAt: '2026-10-26T16:20:00-03:00',
    updatedBy: you,
    wordCount: 540,
  }),
  doc({
    id: 'doc-merge-screen',
    title: 'Merging two records: screen flow',
    location: [work, intake, documents],
    excerpt: 'The steps of the merge, from the suggestion to the confirmation, with the messages of each state.',
    updatedAt: '2026-10-24T11:00:00-03:00',
    updatedBy: codex,
    wordCount: 1015,
  }),
  doc({
    id: 'doc-funnel-metrics',
    title: 'Funnel metrics and where each number comes from',
    location: [work, intake, documents],
    excerpt: 'One line per metric: the question it answers, the table it reads and who looks at it.',
    updatedAt: '2026-10-23T09:30:00-03:00',
    updatedBy: geminiCli,
    wordCount: 1420,
  }),
  doc({
    id: 'doc-glossary',
    title: 'Glossary',
    location: [work, intake, documents],
    excerpt: 'Lead, candidate, position and profile: what each word means here, so that everyone uses the same one.',
    updatedAt: '2026-10-16T14:00:00-03:00',
    updatedBy: you,
    wordCount: 330,
  }),
  doc({
    id: 'doc-task-template',
    title: 'Task template',
    location: [work, intake, documents],
    excerpt: 'Context, expected result, acceptance criteria and out of scope. Copy this page when you open a task for the team.',
    updatedAt: '2026-10-21T10:00:00-03:00',
    updatedBy: you,
    wordCount: 184,
  }),
  doc({
    id: 'doc-one-profile',
    title: 'One profile per person',
    location: [work, intake, documents, decisions],
    excerpt: 'Decision: a person has a single profile, even with several open positions. The alternatives and the reasons are listed below.',
    updatedAt: '2026-10-19T15:40:00-03:00',
    updatedBy: you,
    wordCount: 640,
  }),
  doc({
    id: 'doc-dedupe',
    title: 'Deduplicate by email and phone',
    location: [work, intake, documents, decisions],
    excerpt: 'Two records with the same normalized email are the same person. The phone only suggests a merge, and a person confirms it.',
    updatedAt: '2026-10-14T11:05:00-03:00',
    updatedBy: codex,
    wordCount: 912,
  }),
  doc({
    id: 'doc-weekly-report',
    title: 'Weekly intake report',
    location: [work, intake, reports],
    excerpt: 'History of the updates sent to the operations team. The agent reads the last entry marked as sent to know where to start.',
    updatedAt: '2026-10-25T09:00:00-03:00',
    updatedBy: codex,
    wordCount: 316,
  }),
  doc({
    id: 'doc-api-guide',
    title: 'Public API guide',
    location: [work, platform],
    excerpt: 'Authentication, pagination, errors and rate limits, with one example per endpoint.',
    updatedAt: '2026-10-23T17:20:00-03:00',
    updatedBy: you,
    wordCount: 2740,
    editing: you,
  }),
  doc({
    id: 'doc-deploy',
    title: 'Deploy checklist',
    location: [work, platform],
    excerpt: 'Before, during and after a deploy. Every item has an owner and a way to undo it.',
    updatedAt: '2026-10-09T13:00:00-03:00',
    updatedBy: you,
    wordCount: 402,
  }),
  doc({
    id: 'doc-queue-incident',
    title: 'Queue stopped on Oct 12: what happened',
    location: [work, platform, incidents],
    excerpt: 'Timeline, root cause and the three actions that came out of the review. The worker lost its connection and did not retry.',
    updatedAt: '2026-10-13T18:30:00-03:00',
    updatedBy: claudeCode,
    wordCount: 1105,
  }),
  doc({
    id: 'doc-study-path',
    title: 'Study path: conversational AI',
    location: [work],
    excerpt: 'What to read and in which order, from the basics of turn taking to evaluating a voice agent in production.',
    updatedAt: '2026-10-25T10:15:00-03:00',
    updatedBy: claudeCode,
    wordCount: 1360,
  }),
  doc({
    id: 'doc-remote-chat',
    title: 'Spike: native chat over a remote workspace',
    location: [personal, agentKit],
    excerpt: 'Consolidated plan after comparing the alternatives and two rounds of review. The recommendation is to keep the session on the remote side.',
    updatedAt: '2026-10-25T08:45:00-03:00',
    updatedBy: geminiCli,
    wordCount: 1890,
  }),
  doc({
    id: 'doc-whiteboards',
    title: 'Whiteboards inside a doc',
    location: [personal, homeLab, homeLabTasks],
    excerpt: 'Options to draw inside a doc, what each one costs and how it would be saved.',
    updatedAt: '2026-10-18T20:10:00-03:00',
    updatedBy: codex,
    wordCount: 770,
  }),
  doc({
    id: 'doc-pull-requests',
    title: 'Pull requests linked to a task',
    location: [personal, homeLab, homeLabTasks],
    excerpt: 'How a pull request shows up on the task and what changes when it is merged.',
    updatedAt: '2026-10-17T19:00:00-03:00',
    updatedBy: codex,
    wordCount: 655,
  }),
  doc({
    id: 'doc-network',
    title: 'Home network map',
    location: [personal, homeLab],
    excerpt: 'Addresses, devices and what runs on each one.',
    updatedAt: '2026-08-30T16:00:00-03:00',
    updatedBy: you,
    wordCount: 298,
    source: vaultNote('Home/Network.md'),
  }),
  doc({
    id: 'doc-deep-work',
    title: 'Notes on Deep Work',
    location: [personal, readings],
    excerpt: 'The chapters that mattered, with the passages I want to reread and what I tried in practice.',
    updatedAt: '2026-09-28T21:30:00-03:00',
    updatedBy: you,
    wordCount: 1460,
    source: vaultNote('Readings/Deep Work.md'),
  }),
  doc({
    id: 'doc-reading-queue',
    title: 'Reading queue',
    location: [personal, readings],
    excerpt: '',
    updatedAt: '2026-10-02T07:50:00-03:00',
    updatedBy: you,
    wordCount: 0,
  }),
  doc({
    id: 'doc-weekly-notes',
    title: 'Weekly notes',
    location: [journal],
    excerpt: 'One paragraph a week: what went well, what did not, what comes next.',
    updatedAt: '2026-10-26T22:00:00-03:00',
    updatedBy: you,
    wordCount: 2210,
  }),
];

function docsAt(parent: PathSegment): DocNode[] {
  return outlineDocs.filter(({ location }) => location[location.length - 1]?.id === parent.id).map(({ id, title }) => ({ id, title }));
}

function list(segment: PathSegment, openCount: number): ListNode {
  return { id: segment.id, name: segment.name, openCount, docs: docsAt(segment) };
}

function folder(segment: PathSegment, folders: FolderNode[] = [], lists: ListNode[] = []): FolderNode {
  return { id: segment.id, name: segment.name, folders, lists, docs: docsAt(segment) };
}

function space(segment: PathSegment, folders: FolderNode[] = [], lists: ListNode[] = []): SpaceNode {
  return { id: segment.id, name: segment.name, folders, lists, docs: docsAt(segment) };
}

const intakeTasks: ListNode = { id: 'l-intake', name: 'Tasks', openCount: 23 };
const videos: PathSegment = { id: 'f-videos', name: 'Videos', kind: 'folder' };

export const outlineSpaces: SpaceNode[] = [
  space(work, [
    folder(intake, [folder(documents, [folder(decisions)]), folder(reports)], [intakeTasks]),
    folder(platform, [], [list(incidents, 2)]),
  ]),
  space(personal, [folder(readings), folder(homeLab, [], [list(homeLabTasks, 3)]), folder(agentKit), folder(videos)]),
  space(journal),
];

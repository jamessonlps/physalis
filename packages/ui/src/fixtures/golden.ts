import type { ChatCitation } from '#lib/chat';
import type { GoldenCandidateItem } from '#lib/golden';

const citationDoc: ChatCitation = {
  n: 1,
  kind: 'doc',
  ref: 'Hybrid search',
  title: 'Hybrid search: layers and fusion',
  revision: 7,
  excerpt: 'The lexical and vector layers run together, fused by Reciprocal Rank Fusion.',
  where: 'Brain › Architecture',
};

const citationTask: ChatCitation = {
  n: 2,
  kind: 'task',
  ref: 'TASK-130',
  title: 'Measure p95 of lexical search',
  revision: 2,
  excerpt: 'Measure the p95 of lexical search with 10k items, with and without unaccent, before turning on the fusion.',
  where: 'Physalis › v1 › Brain',
};

export const goldenWrongSource: GoldenCandidateItem = {
  id: 'golden-1',
  state: 'pending',
  cause: 'ranking',
  suggestedCause: 'ranking',
  rating: { reason: 'wrong-source', note: 'The right source was the fusion doc, not the task about p95.' },
  conversationTitle: 'How the search fuses the layers',
  question: 'How does hybrid search combine the results of the two layers?',
  answer: {
    markdown: 'Fusion uses the average of the distances of the two layers [2], and the cutoff is 0.8.',
    citations: [citationDoc, citationTask],
    unsupportedClaims: 1,
    stopped: false,
  },
  createdAt: '2026-11-18T14:32:00-03:00',
  decidedAt: null,
  note: null,
};

export const goldenNoSource: GoldenCandidateItem = {
  id: 'golden-2',
  state: 'pending',
  cause: 'search',
  suggestedCause: 'search',
  rating: { reason: 'not-found', note: null },
  conversationTitle: 'Contract deadline with the print shop',
  question: 'What is the delivery deadline agreed with the print shop?',
  answer: {
    markdown: 'I found none about the contract with the print shop. The deadline is usually 15 days.',
    citations: [],
    unsupportedClaims: 2,
    stopped: false,
  },
  createdAt: '2026-11-17T09:10:00-03:00',
  decidedAt: null,
  note: null,
};

export const goldenOutdated: GoldenCandidateItem = {
  id: 'golden-3',
  state: 'pending',
  cause: 'outdated',
  suggestedCause: 'outdated',
  rating: { reason: 'outdated', note: null },
  conversationTitle: 'Postgres version',
  question: 'Which Postgres version does the environment use?',
  answer: {
    markdown: 'The environment uses Postgres 16 [1].',
    citations: [{ ...citationDoc, n: 1, title: 'Dev infrastructure', ref: 'Infrastructure', excerpt: 'The compose file starts Postgres 16 with pgvector.' }],
    unsupportedClaims: 0,
    stopped: true,
  },
  createdAt: '2026-11-16T18:45:00-03:00',
  decidedAt: null,
  note: null,
};

export const goldenAccepted: GoldenCandidateItem = {
  ...goldenWrongSource,
  id: 'golden-4',
  state: 'accepted',
  cause: 'context',
  conversationTitle: 'Import dependencies',
  question: 'What blocks the Obsidian import?',
  createdAt: '2026-11-10T11:00:00-03:00',
  decidedAt: '2026-11-12T08:20:00-03:00',
  note: 'It should have read the whole list Backend.',
};

export const goldenRejected: GoldenCandidateItem = {
  ...goldenNoSource,
  id: 'golden-5',
  state: 'rejected',
  rating: { reason: 'other', note: null },
  cause: 'other',
  suggestedCause: 'other',
  conversationTitle: 'Week summary',
  question: 'Summarize what changed this week.',
  answer: { markdown: 'This week, hybrid search [1] and the p95 measurement [2] came in.', citations: [citationDoc, citationTask], unsupportedClaims: 0, stopped: false },
  createdAt: '2026-11-09T16:00:00-03:00',
  decidedAt: '2026-11-09T16:30:00-03:00',
  note: 'I rated it badly by accident.',
};

export const goldenPending: GoldenCandidateItem[] = [goldenWrongSource, goldenNoSource, goldenOutdated];

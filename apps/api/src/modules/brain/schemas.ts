import {
  SearchTasksPage,
  SearchPage,
  GoldenCandidate,
  GoldenDecisionResponse,
  ListGoldenReviewOutput,
  GoldenDecisionInput,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const SearchTasksOutputSchema = SearchTasksPage.extend({}).openapi('SearchTasksOutput');

export const SearchPageSchema = SearchPage.extend({}).openapi('SearchPage');

const GoldenCandidateSchema = GoldenCandidate.extend({}).openapi('GoldenCandidate');

export const ListGoldenReviewOutputSchema = ListGoldenReviewOutput.extend({ items: z.array(GoldenCandidateSchema) }).openapi('ListGoldenReviewOutput');

const [acceptInput, rejectInput] = GoldenDecisionInput.options;

export const GoldenDecisionInputSchema = z.discriminatedUnion('decision', [acceptInput.extend({}), rejectInput.extend({})]).openapi('GoldenDecisionInput');

export const GoldenDecisionResponseSchema = GoldenDecisionResponse.extend({ candidate: GoldenCandidateSchema }).openapi('GoldenDecisionResponse');

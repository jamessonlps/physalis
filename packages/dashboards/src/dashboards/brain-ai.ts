import { histogram, metric } from '../names.ts';
import { bars, bigNumber, delta, grid, limits, quantile, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { L, UIDS, link, spendUsd, spendVsDailyLimit } from '../shared.ts';

const DURATION = histogram('gen_ai.client.operation.duration');
const TOKENS = histogram('gen_ai.client.token.usage');
const ANSWERS = metric('physalis.chat.answers');
const TOOLS = metric('physalis.chat.tool_calls');
const SEARCH = metric('physalis.search.requests');

const PER_INTERVAL = '$__interval';

export const brainAi: DashboardSpec = {
  uid: UIDS.ai,
  title: 'Brain and AI',
  description: 'Spend, calls, tokens, latency and failures of the AI calls by provider, model and feature (chat, actions, search, embedding), the chat outcomes, the tools and the degraded search.',
  rows: [
    {
      title: 'Spend',
      cells: [
        bars({
          title: 'Spend today against the daily limit',
          description: "Today's spend of each provider divided by its daily limit. Yellow from 80% (the alert threshold); there is no monthly limit.",
          unit: 'percentunit',
          queries: [{ expr: spendVsDailyLimit('$__range'), legend: '{{gen_ai_provider_name}}', instant: true }],
          steps: limits(0.8, 1),
          min: 0,
          max: 1,
          timeFrom: 'now/d',
          w: 8,
          h: 7,
        }),
        bigNumber({
          title: 'Spend in the interval',
          description: 'Sum of the AI spend in the chosen interval, in dollars.',
          unit: 'currencyUSD',
          queries: [{ expr: `${spendUsd('$__range')} or vector(0)`, legend: 'spend', instant: true }],
          decimals: 2,
          w: 4,
          h: 7,
        }),
        series({
          title: 'Spend by provider and model',
          description: 'Dollars spent in each interval, by provider and model.',
          unit: 'currencyUSD',
          queries: [{ expr: spendUsd(PER_INTERVAL, `${L.provider}, ${L.model}`), legend: '{{gen_ai_provider_name}} · {{gen_ai_request_model}}' }],
          bars: true,
          interval: '1m',
          legendTable: true,
          noValue: 'No spend',
          w: 12,
          h: 7,
        }),
      ],
    },
    {
      title: 'Calls and tokens',
      cells: [
        series({
          title: 'Calls by feature',
          description: 'AI calls in each interval, by feature (chat, actions, search, embedding) and provider.',
          unit: 'none',
          queries: [{ expr: delta(DURATION.count, `${L.feature}, ${L.provider}`, PER_INTERVAL), legend: '{{physalis_feature}} · {{gen_ai_provider_name}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No AI calls',
          w: 8,
          h: 8,
        }),
        series({
          title: 'Input and output tokens',
          description: 'Tokens in each interval, by type (input, output) and feature. Embedding only has input.',
          unit: 'short',
          queries: [{ expr: delta(TOKENS.sum, `${L.tokenType}, ${L.feature}`, PER_INTERVAL), legend: '{{gen_ai_token_type}} · {{physalis_feature}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No tokens',
          w: 8,
          h: 8,
        }),
        grid({
          title: 'By model in the interval',
          description: 'Calls, tokens and spend of each model in the chosen interval.',
          unit: 'none',
          queries: [
            { expr: delta(DURATION.count, `${L.provider}, ${L.model}`, '$__range'), instant: true, table: true },
            { expr: delta(TOKENS.sum, `${L.provider}, ${L.model}`, '$__range'), instant: true, table: true },
            { expr: spendUsd('$__range', `${L.provider}, ${L.model}`), instant: true, table: true },
          ],
          columns: [
            { field: L.provider, title: 'Provider' },
            { field: L.model, title: 'Model' },
            { field: 'Value #A', title: 'Calls', unit: 'none', decimals: 0 },
            { field: 'Value #B', title: 'Tokens', unit: 'short' },
            { field: 'Value #C', title: 'Spend', unit: 'currencyUSD', decimals: 4 },
          ],
          sortBy: 'Spend',
          noValue: 'No AI calls',
          w: 8,
          h: 8,
        }),
      ],
    },
    {
      title: 'Latency and failures',
      cells: [
        series({
          title: 'Latency p50 and p95',
          description: 'Duration of the model call (without the budget reservation or settlement), by operation.',
          unit: 's',
          queries: [
            { expr: quantile(0.5, DURATION.bucket, L.operation), legend: 'p50 · {{gen_ai_operation_name}}', exemplar: true },
            { expr: quantile(0.95, DURATION.bucket, L.operation), legend: 'p95 · {{gen_ai_operation_name}}', exemplar: true },
          ],
          noValue: 'No AI calls',
          w: 12,
          h: 8,
        }),
        series({
          title: 'Failures by type',
          description: 'AI calls that failed in each interval, by error type (timeout, provider, budget...).',
          unit: 'none',
          queries: [{ expr: delta(DURATION.count, `${L.errorType}, ${L.provider}`, PER_INTERVAL, `${L.errorType}!=""`), legend: '{{error_type}} · {{gen_ai_provider_name}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No failures',
          w: 12,
          h: 8,
        }),
      ],
    },
    {
      title: 'Chat and search',
      cells: [
        series({
          title: 'Chat outcomes',
          description: 'Chat answers in each interval: completed, stopped by the person, failed or refused (daily limit or Local only), in the cloud or local.',
          unit: 'none',
          queries: [{ expr: delta(ANSWERS, `${L.outcome}, ${L.providerKind}`, PER_INTERVAL), legend: '{{physalis_outcome}} · {{physalis_provider_kind}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No chat answers',
          w: 8,
          h: 8,
        }),
        series({
          title: 'Chat tools',
          description: 'Chat tool calls in each interval, by tool and outcome.',
          unit: 'none',
          queries: [{ expr: delta(TOOLS, `${L.tool}, ${L.outcome}`, PER_INTERVAL), legend: '{{physalis_tool}} · {{physalis_outcome}}' }],
          bars: true,
          interval: '1m',
          noValue: 'No tool used',
          w: 8,
          h: 8,
        }),
        bigNumber({
          title: 'Tools per answer',
          description: 'Average of chat tool calls per chat answer in the interval.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(TOOLS, '', '$__range')}) / sum(${delta(ANSWERS, '', '$__range')})`, legend: 'per answer', instant: true }],
          decimals: 1,
          noValue: 'No chat answers',
          w: 4,
          h: 4,
        }),
        bigNumber({
          title: 'Degraded search',
          description: 'Share of the hybrid searches in which the semantic layer failed or went past its deadline (only the keyword search answered).',
          unit: 'percentunit',
          queries: [
            {
              expr: `(sum(${delta(SEARCH, '', '$__range', `${L.degraded}="true"`)}) or vector(0)) / sum(${delta(SEARCH, '', '$__range')})`,
              legend: 'degraded',
              instant: true,
            },
          ],
          decimals: 1,
          noValue: 'No searches',
          links: [link.api],
          w: 4,
          h: 4,
        }),
      ],
    },
  ],
};

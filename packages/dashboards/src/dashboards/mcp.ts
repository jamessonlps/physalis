import { metric, spansWithPrefix } from '../names.ts';
import { bigNumber, delta, series } from '../kit.ts';
import type { DashboardSpec } from '../kit.ts';
import { L, UIDS, link, spanCount, spanRate, spans, spanTable } from '../shared.ts';

const CALLS = metric('physalis.mcp.tool_calls');
const LIMITED = metric('physalis.mcp.rate_limited');
const AGENT_SPANS = spansWithPrefix('agent_session.', 'session.');
const PLAN_SPANS = spansWithPrefix('plan.');
const MCP_SPANS = [...spansWithPrefix('mcp_tool.', 'mcp_resource.', 'mcp_token.'), ...AGENT_SPANS, ...PLAN_SPANS];

export const mcp: DashboardSpec = {
  uid: UIDS.mcp,
  title: 'MCP and agents',
  description: 'MCP server tool calls by tool and outcome, the 429s from the per-token limit, and the agent sessions and plans from the trace metrics.',
  rows: [
    {
      title: 'In the interval',
      cells: [
        bigNumber({
          title: 'Tool calls',
          description: 'MCP tool calls in the chosen interval.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(CALLS, '', '$__range')}) or vector(0)`, legend: 'calls', instant: true }],
          w: 6,
          h: 4,
        }),
        bigNumber({
          title: 'With errors',
          description: 'Share of the tool calls that ended in error (validation, permission, not found, quota).',
          unit: 'percentunit',
          queries: [{ expr: `(sum(${delta(CALLS, '', '$__range', `${L.outcome}="error"`)}) or vector(0)) / sum(${delta(CALLS, '', '$__range')})`, legend: 'with errors', instant: true }],
          decimals: 1,
          noValue: 'No calls',
          links: [link.logs],
          w: 6,
          h: 4,
        }),
        bigNumber({
          title: 'Refused by the limit (429)',
          description: 'MCP requests refused with 429 by the per-token limit (MCP_RATE_LIMIT_PER_MINUTE) in the interval.',
          unit: 'none',
          queries: [{ expr: `sum(${delta(LIMITED, '', '$__range')}) or vector(0)`, legend: '429', instant: true }],
          w: 6,
          h: 4,
        }),
        bigNumber({
          title: 'Agent sessions opened',
          description: 'Agent sessions created in the interval, from the metrics Tempo derives from the traces.',
          unit: 'none',
          queries: [{ expr: `sum(${spanCount('span_name', '$__range', spans(['agent_session.create']))}) or vector(0)`, legend: 'sessions', instant: true }],
          w: 6,
          h: 4,
        }),
      ],
    },
    {
      title: 'Tools',
      cells: [
        series({
          title: 'Calls by tool and outcome',
          description: 'MCP tool calls in each interval, by tool and outcome (ok, error).',
          unit: 'none',
          queries: [{ expr: delta(CALLS, `${L.tool}, ${L.outcome}`, '$__interval'), legend: '{{physalis_tool}} · {{physalis_outcome}}' }],
          bars: true,
          interval: '1m',
          legendTable: true,
          noValue: 'No tool call',
          w: 16,
          h: 9,
        }),
        series({
          title: 'Refused by the limit (429)',
          description: 'MCP requests refused with 429 in each interval.',
          unit: 'none',
          queries: [{ expr: delta(LIMITED, '', '$__interval'), legend: '429' }],
          bars: true,
          interval: '1m',
          noValue: 'No 429',
          w: 8,
          h: 9,
        }),
      ],
    },
    {
      title: 'Sessions and plans',
      cells: [
        series({
          title: 'Agent sessions',
          description: 'Agent session operations per second (create, extend, end, undo), from the trace metrics.',
          unit: 'ops',
          queries: [{ expr: spanRate('span_name', spans(AGENT_SPANS)), legend: '{{span_name}}' }],
          noValue: 'No session in the interval',
          w: 12,
          h: 8,
        }),
        series({
          title: 'Plans',
          description: 'Plans proposed by the agents and decided by the person (approve, refuse), per second.',
          unit: 'ops',
          queries: [{ expr: spanRate('span_name', spans(PLAN_SPANS)), legend: '{{span_name}}' }],
          noValue: 'No plan in the interval',
          w: 12,
          h: 8,
        }),
        spanTable({
          title: 'MCP operations in the interval',
          description: 'Calls, error share and p95 of the MCP operations (tool, resource, token, session and plan). Click a row to see its traces.',
          filters: [spans(MCP_SPANS)],
          w: 24,
          h: 9,
        }),
      ],
    },
  ],
};

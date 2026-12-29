import { SpanStatusCode } from '@opentelemetry/api';
import type { Span } from '@opentelemetry/api';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { ALLOWED_ATTRIBUTES, NO_SESSION } from './attributes.ts';
import { RecordingLogExporter, RecordingSpanExporter } from './recording-exporters.ts';
import { SPAN_NAMES } from './span-names.ts';
import { startTelemetry } from './start.ts';
import type { TelemetryHandle } from './start.ts';
import { currentTraceContext } from './trace-context.ts';
import type { TraceContextIds } from './trace-context.ts';
import { SpanConventionError, withSpan } from './with-span.ts';
import type { SpanAttributesInput } from './with-span.ts';

const SECRET = 'secret-9f8e7d6c';
const base = { workspace_id: 'ws-1', session_id: 'sess-1', feature: 'tasks' };

let handle: TelemetryHandle | undefined;

afterEach(async () => {
  await handle?.shutdown();
  handle = undefined;
});

function startRecording() {
  const spans = new RecordingSpanExporter();
  handle = startTelemetry({
    serviceName: 'test',
    environment: 'test',
    otlpEndpoint: 'http://127.0.0.1:4318',
    enabled: true,
    spanExporter: spans,
    logExporter: new RecordingLogExporter(),
    scheduledDelayMillis: 60_000,
  });
  return {
    async exported() {
      await handle?.shutdown();
      return spans.spans;
    },
  };
}

async function callUntyped(name: string, attributes: object, fn: () => unknown): Promise<unknown> {
  return await Promise.resolve<unknown>(Reflect.apply(withSpan, undefined, [name, attributes, fn]));
}

function notAnError(): unknown {
  return 'failed';
}

describe('withSpan', () => {
  it('[telemetry:convention] the exported span uses the module name and carries workspace_id, session_id and feature', async () => {
    const recording = startRecording();

    await withSpan(SPAN_NAMES.taskCreate, base, () => 'ok');

    const [span] = await recording.exported();
    expect(span?.name).toBe('task.create');
    expect(span?.attributes).toEqual(base);
  });

  it('[telemetry:convention] requires workspace_id, session_id and feature, and does not call fn without them', async () => {
    startRecording();
    for (const missing of ['workspace_id', 'session_id', 'feature']) {
      const attributes = { ...base, [missing]: undefined };
      let called = false;
      const failure = callUntyped(SPAN_NAMES.taskRead, attributes, () => {
        called = true;
      });

      await expect(failure).rejects.toBeInstanceOf(SpanConventionError);
      await expect(failure).rejects.toThrow(missing);
      expect(called).toBe(false);
    }
  });

  it('[telemetry:convention] rejects an empty required attribute and never repeats values in the message', async () => {
    startRecording();

    const failure = callUntyped(SPAN_NAMES.taskRead, { ...base, session_id: '', 'task.title': SECRET }, () => 1);

    await expect(failure).rejects.toBeInstanceOf(SpanConventionError);
    await expect(failure).rejects.toThrow(/session_id/);
    await expect(failure).rejects.not.toThrow(SECRET);
  });

  it('[telemetry:convention] rejects a span name outside the convention', async () => {
    startRecording();
    let called = false;

    const failure = callUntyped('create task', base, () => {
      called = true;
    });

    await expect(failure).rejects.toBeInstanceOf(SpanConventionError);
    await expect(failure).rejects.toThrow(/SPAN_NAMES/);
    expect(called).toBe(false);
  });

  it('[telemetry:convention] session_id "none" applies outside agent sessions', async () => {
    const recording = startRecording();

    await withSpan(SPAN_NAMES.authLogin, { ...base, session_id: NO_SESSION }, () => undefined);

    const [span] = await recording.exported();
    expect(span?.name).toBe('auth.login');
    expect(span?.attributes['session_id']).toBe('none');
  });

  it('[telemetry:convention] the type signature requires the three attributes and only accepts names from the module', () => {
    expectTypeOf(withSpan).parameter(0).toEqualTypeOf<
      | 'space.create'
      | 'folder.create'
      | 'list.create'
      | 'space.rename'
      | 'folder.rename'
      | 'list.rename'
      | 'space.reorder'
      | 'folder.move'
      | 'list.move'
      | 'tag.create'
      | 'tag.update'
      | 'tag.delete'
      | 'tag.list'
      | 'status.list'
      | 'status.create'
      | 'status.update'
      | 'status.reorder'
      | 'status.delete'
      | 'status.replace'
      | 'field.create'
      | 'field.update'
      | 'field.delete'
      | 'field.list'
      | 'task_fields.set'
      | 'task_fields.list'
      | 'task_links.list'
      | 'task_links.add'
      | 'task_links.remove'
      | 'task_links.candidates'
      | 'task_recurrence.get'
      | 'task_recurrence.set'
      | 'task_recurrence.spawn'
      | 'task_tags.set'
      | 'task_tags.list'
      | 'reminder.create'
      | 'reminder.list'
      | 'reminder.delete'
      | 'reminder.retry'
      | 'reminder.dispatch'
      | 'notification.list'
      | 'notification.unread_count'
      | 'notification.read'
      | 'notification.read_all'
      | 'notification.cleanup'
      | 'comment.list'
      | 'comment.create'
      | 'comment.edit'
      | 'comment.delete'
      | 'favorite.list'
      | 'favorite.set'
      | 'favorite.unset'
      | 'view.list'
      | 'view.create'
      | 'view.update'
      | 'view.delete'
      | 'view.save_origin'
      | 'doc.create'
      | 'doc.read'
      | 'doc.list'
      | 'doc.rename'
      | 'doc_version.list'
      | 'doc_version.read'
      | 'doc_version.restore'
      | 'doc_version.prune'
      | 'doc.move'
      | 'doc.restore'
      | 'doc.list_archived'
      | 'doc.archive'
      | 'doc.delete'
      | 'doc.restore_from_trash'
      | 'doc.purge'
      | 'doc.append'
      | 'doc.edit'
      | 'collab.authenticate'
      | 'collab.load'
      | 'collab.store'
      | 'collab.apply_operation'
      | 'checklist.create'
      | 'checklist.rename'
      | 'checklist.delete'
      | 'checklist.list'
      | 'checklist_item.add'
      | 'checklist_item.update'
      | 'checklist_item.delete'
      | 'checklist_item.reorder'
      | 'task.create'
      | 'task.read'
      | 'task.update'
      | 'task.reorder'
      | 'task.move'
      | 'task.move_undo'
      | 'task.bulk_update'
      | 'task.bulk_update_undo'
      | 'task.set_parent'
      | 'task.list'
      | 'task.archive'
      | 'task.restore'
      | 'task.list_archived'
      | 'task.delete'
      | 'task.restore_from_trash'
      | 'task.purge'
      | 'task.list_trash'
      | 'trash.purge'
      | 'task.subtasks'
      | 'task.activity'
      | 'hierarchy.read'
      | 'hierarchy.list_statuses'
      | 'hierarchy.list_ids_under_root'
      | 'actors.list'
      | 'my_work.read'
      | 'search.lexical'
      | 'auth.login'
      | 'auth.logout'
      | 'auth.change_password'
      | 'auth.update_profile'
      | 'auth.first_access'
      | 'auth.login_identity'
      | 'auth.throttle'
      | 'mcp_token.create'
      | 'mcp_token.list'
      | 'mcp_token.revoke'
      | 'mcp_token.authenticate'
      | 'agent_session.create'
      | 'agent_session.end'
      | 'agent_session.extend'
      | 'agent_session.list'
      | 'agent_session.read'
      | 'session.undo_preview'
      | 'session.undo'
      | 'mcp_tool.call'
      | 'mcp_resource.read'
      | 'backup_overview.read'
      | 'backup_destination.update'
      | 'backup_destination.read_for_ops'
      | 'backup_sealing_key.read'
      | 'backup_validation.request'
      | 'backup_validation.take'
      | 'backup_validation.record'
      | 'backup_run.start'
      | 'backup_run.finish'
      | 'backup_lock.run'
      | 'backup_ops_key.publish'
      | 'backup_ops.heartbeat'
      | 'backup_run.close_orphans'
      | 'backup_run.discard_running'
      | 'backup_state.read_for_ops'
      | 'backup_snapshot.run'
      | 'backup.run'
      | 'backup.destination.check'
      | 'backup.migrate'
      | 'backup.restore_drill'
      | 'backup.restore'
      | 'file.upload'
      | 'file.open'
      | 'file.discard'
      | 'file.cleanup'
      | 'attachment.list'
      | 'attachment.add'
      | 'attachment.remove'
      | 'job.run'
      | 'index.publish'
      | 'index.sweep'
      | 'plan.propose'
      | 'plan.list'
      | 'plan.get'
      | 'plan.approve'
      | 'plan.reject'
      | 'link.extract'
      | 'link.sweep'
      | 'graph.expand'
      | 'extract.run'
      | 'extract.file'
      | 'import.begin'
      | 'import.record_note'
      | 'import.finish'
      | 'import.retry_request'
      | 'import.retry_run'
      | 'import.read'
      | 'change_feed.connect'
      | 'golden.list'
      | 'golden.decide'
      | 'eval.record'
      | 'github_credential.set'
      | 'github_credential.remove'
      | 'github_settings.read'
      | 'pull_request.link'
      | 'pull_request.unlink'
      | 'pull_request.list'
      | 'github.sync'
      | 'oauth_client.register'
      | 'oauth_client.read'
      | 'oauth_client.store'
      | 'oauth_request.create'
      | 'oauth_request.read'
      | 'oauth_request.approve'
      | 'oauth_request.deny'
      | 'oauth_token.exchange'
      | 'oauth_token.refresh'
      | 'oauth_token.revoke'
      | 'oauth_token.authenticate'
      | 'ai.generate'
      | 'ai.embed'
      | 'ai_budget.reserve'
      | 'ai_budget.settle'
      | 'ai_budget.release'
      | 'ai_usage.read'
      | 'ai_policy.set'
      | 'ai_policy.list'
      | 'ai_policy.local_only_lists'
      | 'ai_credential.set'
      | 'ai_credential.remove'
      | 'ai_app_models.set'
      | 'ai_brain_ability.set'
      | 'ai_settings.load'
      | 'search.hybrid'
      | 'search.semantic'
      | 'ai_context.task'
      | 'ai_context.list'
      | 'backup.rotate_key'
      | 'backup_ops_key.read'
      | 'backup_ops_key.commit_rotation'
      | 'chat.conversation_list'
      | 'chat.conversation_create'
      | 'chat.conversation_read'
      | 'chat.conversation_rename'
      | 'chat.conversation_delete'
      | 'chat.turn_start'
      | 'chat.turn_check'
      | 'chat.turn_finish'
      | 'chat.rate'
      | 'chat.unrate'
      | 'chat.source_read'
      | 'chat.sources_describe'
      | 'chat.tasks_list'
      | 'chat.context_expand'
      | 'chat.context_options'
      | 'chat.answer'
      | 'chat.tool'
      | 'chat_proposal.accept'
      | 'chat_proposal.discard'
      | 'chat_edit.apply'
      | 'chat_edit.undo'
      | 'chat_export.run'
      | 'chat_usage.read'
    >();
    expectTypeOf<{ workspace_id: string; feature: string }>().not.toExtend<SpanAttributesInput>();
    expectTypeOf<{ workspace_id: string; session_id: string; feature: string }>().toExtend<SpanAttributesInput>();
  });

  it('returns the result of fn, synchronous or asynchronous, and hands over the active span', async () => {
    const recording = startRecording();

    const sync = await withSpan(SPAN_NAMES.taskRead, base, () => 41 + 1);
    const async = await withSpan(SPAN_NAMES.taskRead, base, (span: Span) => {
      span.setAttribute('search.result_count', 3);
      return Promise.resolve('after');
    });

    expect(sync).toBe(42);
    expect(async).toBe('after');
    const spans = await recording.exported();
    expect(spans.map((span) => span.attributes['search.result_count'])).toEqual([undefined, 3]);
  });

  it('drops extra undefined attributes and keeps the defined ones', async () => {
    const recording = startRecording();

    await withSpan(SPAN_NAMES.searchLexical, { ...base, 'search.result_count': 2, 'search.result_layers': undefined }, () => 0);

    const [span] = await recording.exported();
    expect(span?.attributes).toEqual({ ...base, 'search.result_count': 2 });
  });

  it('chains spans: the inner one has the outer one as its parent', async () => {
    const recording = startRecording();

    await withSpan(SPAN_NAMES.taskCreate, base, () => withSpan(SPAN_NAMES.taskRead, base, () => 0));

    const spans = await recording.exported();
    const inner = spans.find((span) => span.name === 'task.read');
    const outer = spans.find((span) => span.name === 'task.create');
    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
    expect(inner?.spanContext().traceId).toBe(outer?.spanContext().traceId);
  });

  it('marks an error on the span with its type, rethrows the original error and does not export the message', async () => {
    const recording = startRecording();
    class ConflictError extends Error {}
    const original = new ConflictError(`conflict with ${SECRET}`);

    await expect(
      withSpan(SPAN_NAMES.taskCreate, base, () => {
        throw original;
      }),
    ).rejects.toBe(original);

    const [span] = await recording.exported();
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR });
    expect(span?.attributes['error.type']).toBe('ConflictError');
    expect(span?.events.map((event) => [event.name, event.attributes])).toEqual([
      ['exception', { 'exception.type': 'ConflictError' }],
    ]);
    expect(JSON.stringify([span?.attributes, span?.events, span?.status])).not.toContain(SECRET);
  });

  it('also marks an error when an async fn rejects with something that is not an Error', async () => {
    const recording = startRecording();

    const reason = notAnError();

    await expect(withSpan(SPAN_NAMES.authLogout, base, async () => {
        await Promise.resolve();
        throw reason;
      })).rejects.toBe(reason);

    const [span] = await recording.exported();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes['error.type']).toBe('string');
  });

  it('ends the span even when fn fails', async () => {
    const recording = startRecording();

    await expect(
      withSpan(SPAN_NAMES.taskRead, base, () => {
        throw new Error('x');
      }),
    ).rejects.toThrow('x');

    const [span] = await recording.exported();
    expect(span?.ended).toBe(true);
  });

  it('works with telemetry off: fn runs and the result comes back', async () => {
    await expect(withSpan(SPAN_NAMES.taskRead, base, () => 'no sdk')).resolves.toBe('no sdk');
  });
});

describe('[telemetry:span-job] span of a queue job', () => {
  const jobAttributes = {
    ...base,
    session_id: 'none',
    feature: 'jobs',
    'job.queue': 'reminders.dispatch',
    'job.attempt': 2,
    'job.outcome': 'retry',
  };

  it('[telemetry:span-job] with root, it opens another trace and carries the link to the trace of whoever enqueued it', async () => {
    const recording = startRecording();
    let producer: TraceContextIds | undefined;

    await withSpan(SPAN_NAMES.taskCreate, base, async () => {
      producer = currentTraceContext();
      await withSpan(SPAN_NAMES.jobRun, jobAttributes, () => 0, { root: true, links: producer === undefined ? [] : [producer] });
    });

    const spans = await recording.exported();
    const job = spans.find((span) => span.name === 'job.run');
    const outer = spans.find((span) => span.name === 'task.create');
    expect(producer).toEqual({ traceId: outer?.spanContext().traceId, spanId: outer?.spanContext().spanId });
    expect(job?.spanContext().traceId).not.toBe(outer?.spanContext().traceId);
    expect(job?.parentSpanContext).toBeUndefined();
    expect(job?.links.map((link) => [link.context.traceId, link.context.spanId])).toEqual([[producer?.traceId, producer?.spanId]]);
  });

  it('[telemetry:span-job] without the options the behavior is the same as before: it continues the active trace and carries no link', async () => {
    const recording = startRecording();

    await withSpan(SPAN_NAMES.taskCreate, base, () => withSpan(SPAN_NAMES.jobRun, jobAttributes, () => 0));
    await withSpan(SPAN_NAMES.jobRun, jobAttributes, () => 0, {});

    const spans = await recording.exported();
    const [inner, outer, alone] = [spans[0], spans[1], spans[2]];
    expect(inner?.name).toBe('job.run');
    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
    expect(inner?.spanContext().traceId).toBe(outer?.spanContext().traceId);
    expect(inner?.links).toEqual([]);
    expect(alone?.links).toEqual([]);
    expect(alone?.parentSpanContext).toBeUndefined();
  });

  it('[telemetry:span-job] the job.* attributes are exported through the allowed list, and job.id is not', async () => {
    const recording = startRecording();

    await withSpan(SPAN_NAMES.jobRun, { ...jobAttributes, 'job.id': '019a0000-0000-7000-8000-000000000042' }, () => 0);

    const [span] = await recording.exported();
    expect(span?.attributes).toEqual(jobAttributes);
    expect(ALLOWED_ATTRIBUTES.has('job.queue')).toBe(true);
    expect(ALLOWED_ATTRIBUTES.has('job.attempt')).toBe(true);
    expect(ALLOWED_ATTRIBUTES.has('job.outcome')).toBe(true);
    expect(ALLOWED_ATTRIBUTES.has('job.id')).toBe(false);
  });

  it('[telemetry:span-job] currentTraceContext returns the trace and span of the active span, and nothing outside a span', async () => {
    const recording = startRecording();

    expect(currentTraceContext()).toBeUndefined();
    const inside = await withSpan(SPAN_NAMES.taskRead, base, () => currentTraceContext());

    const [span] = await recording.exported();
    expect(inside).toEqual({ traceId: span?.spanContext().traceId, spanId: span?.spanContext().spanId });
    expect(inside?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(inside?.spanId).toMatch(/^[0-9a-f]{16}$/);
  });
});

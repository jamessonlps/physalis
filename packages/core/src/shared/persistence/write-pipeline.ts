import { forbidden, type ActorId, type ActorKind, type ExecutionContext, type ExecutionContextInput, type UserId } from '@physalis/contracts';
import { activity, type Database } from '@physalis/db';
import { withSpan, type SpanName } from '@physalis/telemetry';
import type { Span } from '@opentelemetry/api';
import type { z } from 'zod';
import type { TargetChain, WriteScopes } from '../domain/agent-scope.ts';
import type { ReadScope } from '../domain/read-scope.ts';
import { parseContext, resolveTraceId } from '../domain/context.ts';
import { parseIdempotencyKey } from '../domain/idempotency-key.ts';
import { DomainFailure } from '../domain/errors.ts';
import { requestHash, type CanonicalValue } from '../domain/request-hash.ts';
import { assertActorInWorkspace, assertUserActor } from './access.ts';
import { authorizeAgentWrite, chargeAgentWrite, lockAgentSession, type AgentLock, type AgentWrite } from './agent-gate.ts';
import { claimIdempotencyKey, storeResponse, type IdempotencyScope } from './idempotency.ts';
import { readTokenScope } from './read-scope.ts';
import { FEATURES, spanAttributes } from './spans.ts';
import { inTransaction, type Transaction } from './transaction.ts';

type Feature = (typeof FEATURES)[keyof typeof FEATURES];

export interface ActivityEntry {
  readonly operation: string;
  readonly itemId: string | null;
  readonly before: CanonicalValue | null;
  readonly after: CanonicalValue | null;
  readonly revision: number | null;
  readonly sessionId: string | null;
}

export interface WriteEnv<Request, Prepared> {
  readonly tx: Transaction;
  readonly ctx: ExecutionContext;
  readonly request: Request;
  readonly scope: IdempotencyScope;
  readonly traceId: string | null;
  readonly span: Span;
  readonly prepared: Prepared;
  readonly recordActivity: (entry: ActivityEntry) => Promise<void>;
}

export type WriteEffect<Stored, Fresh> =
  | { readonly stored: Stored; readonly fresh: Fresh }
  | { readonly replay: Stored }
  | { readonly refuse: Fresh };

export type WriteOutcome<Stored, Fresh> =
  | { readonly replayed: true; readonly response: Stored }
  | { readonly replayed: false; readonly response: Fresh };

export interface AgentCharge {
  readonly write: AgentWrite | null;
  readonly charge: (locate: () => Promise<TargetChain>) => Promise<string | null>;
}

export interface AgentGate<Lock extends AgentLock> {
  readonly lock: Lock;
  readonly authorize: () => Promise<AgentCharge>;
}

export type TokenTargets<Request> = (tx: Transaction, ctx: ExecutionContext, request: Request, scope: ReadScope) => Promise<void>;

export const NO_EXISTING_TARGET: TokenTargets<unknown> = () => Promise.resolve();

interface WriteDescriptionBase<Request, Stored, Prepared> {
  readonly span: SpanName;
  readonly feature: Feature;
  readonly operation: string;
  readonly normalize: () => Request;
  readonly hash: (request: Request) => CanonicalValue;
  readonly storedSchema: z.ZodType<Stored>;
  readonly prepare: (request: Request, span: Span) => Promise<Prepared>;
  readonly onReplay?: (stored: Stored, span: Span) => void;
}

export interface PersonModeWrite<Request, Stored, Fresh, Prepared> extends WriteDescriptionBase<Request, Stored, Prepared> {
  readonly access: 'person';
  readonly run: (env: WriteEnv<Request, Prepared>) => Promise<WriteEffect<Stored, Fresh>>;
}

export interface UserModeWrite<Request, Stored, Fresh, Prepared> extends WriteDescriptionBase<Request, Stored, Prepared> {
  readonly access: 'user';
  readonly run: (env: WriteEnv<Request, Prepared> & { readonly userId: UserId }) => Promise<WriteEffect<Stored, Fresh>>;
}

export interface AgentModeWrite<Request, Stored, Fresh, Prepared> extends WriteDescriptionBase<Request, Stored, Prepared> {
  readonly access: 'agent';
  readonly scopes: WriteScopes;
  readonly now: Date;
  readonly tokenTargets: TokenTargets<Request>;
  readonly run: (env: WriteEnv<Request, Prepared> & { readonly gate: AgentGate<NonNullable<AgentLock>> }) => Promise<WriteEffect<Stored, Fresh>>;
}

export interface PersonOrAgentModeWrite<Request, Stored, Fresh, Prepared> extends WriteDescriptionBase<Request, Stored, Prepared> {
  readonly access: 'person-or-agent';
  readonly scopes: WriteScopes;
  readonly now: Date;
  readonly tokenTargets: TokenTargets<Request>;
  readonly run: (
    env: WriteEnv<Request, Prepared> & { readonly kind: ActorKind; readonly gate: AgentGate<AgentLock> },
  ) => Promise<WriteEffect<Stored, Fresh>>;
}

export interface DelegatedModeWrite<Request, Stored, Fresh, Prepared> extends WriteDescriptionBase<Request, Stored, Prepared> {
  readonly access: 'delegated';
  readonly admit: (tx: Transaction, ctx: ExecutionContext, request: Request, span: Span) => Promise<ActorId>;
  readonly run: (env: WriteEnv<Request, Prepared> & { readonly claimActorId: ActorId }) => Promise<WriteEffect<Stored, Fresh>>;
}

export type IdempotentWrite<Request, Stored, Fresh, Prepared> =
  | PersonModeWrite<Request, Stored, Fresh, Prepared>
  | UserModeWrite<Request, Stored, Fresh, Prepared>
  | AgentModeWrite<Request, Stored, Fresh, Prepared>
  | PersonOrAgentModeWrite<Request, Stored, Fresh, Prepared>
  | DelegatedModeWrite<Request, Stored, Fresh, Prepared>;

export function prepareNothing(): Promise<undefined> {
  return Promise.resolve(undefined);
}

interface Admitted<Extra> {
  readonly claimActorId: ActorId;
  readonly open: () => Promise<Extra>;
}

type Admission<Request, Extra> = (tx: Transaction, ctx: ExecutionContext, request: Request, span: Span) => Promise<Admitted<Extra>>;

export function executeIdempotentWrite<Request, Stored, Fresh, Prepared>(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  write: IdempotentWrite<Request, Stored, Fresh, Prepared>,
): Promise<WriteOutcome<Stored, Fresh>> {
  switch (write.access) {
    case 'person':
      return ritual(db, context, idempotencyKey, write, admitPerson, write.run);
    case 'user':
      return ritual(db, context, idempotencyKey, write, admitUser, write.run);
    case 'agent':
      return ritual(db, context, idempotencyKey, write, admitAgent(write.scopes, write.now, write.tokenTargets), write.run);
    case 'person-or-agent':
      return ritual(db, context, idempotencyKey, write, admitPersonOrAgent(write.scopes, write.now, write.tokenTargets), write.run);
    case 'delegated':
      return ritual(db, context, idempotencyKey, write, admitDelegated(write.admit), write.run);
  }
}

async function admitPerson(tx: Transaction, ctx: ExecutionContext): Promise<Admitted<object>> {
  if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
  return { claimActorId: ctx.actorId, open: () => Promise.resolve({}) };
}

async function admitUser(tx: Transaction, ctx: ExecutionContext): Promise<Admitted<{ readonly userId: UserId }>> {
  const userId = await assertUserActor(tx, ctx);
  return { claimActorId: ctx.actorId, open: () => Promise.resolve({ userId }) };
}

function admitDelegated<Request>(admit: DelegatedModeWrite<Request, unknown, unknown, unknown>['admit']): Admission<Request, { readonly claimActorId: ActorId }> {
  return async (tx, ctx, request, span) => {
    const claimActorId = await admit(tx, ctx, request, span);
    return { claimActorId, open: () => Promise.resolve({ claimActorId }) };
  };
}

function authorizeFor(tx: Transaction, lock: AgentLock, scopes: WriteScopes, span: Span) {
  return (): Promise<AgentCharge> => {
    const write = authorizeAgentWrite(lock, scopes, span);
    return Promise.resolve({ write, charge: (locate) => chargeAgentWrite(tx, write, locate) });
  };
}

async function checkTokenTargets<Request>(tx: Transaction, ctx: ExecutionContext, request: Request, tokenTargets: TokenTargets<Request>): Promise<void> {
  const scope = await readTokenScope(tx, ctx);
  if (scope !== null) await tokenTargets(tx, ctx, request, scope);
}

function admitAgent<Request>(
  scopes: WriteScopes,
  now: Date,
  tokenTargets: TokenTargets<Request>,
): Admission<Request, { readonly gate: AgentGate<NonNullable<AgentLock>> }> {
  return async (tx, ctx, request, span) => {
    if ((await assertActorInWorkspace(tx, ctx)) === 'user') throw new DomainFailure(forbidden());
    await checkTokenTargets(tx, ctx, request, tokenTargets);
    return {
      claimActorId: ctx.actorId,
      open: async () => {
        const lock = await lockAgentSession(tx, ctx, 'agent', now);
        return { gate: { lock, authorize: authorizeFor(tx, lock, scopes, span) } };
      },
    };
  };
}

function admitPersonOrAgent<Request>(
  scopes: WriteScopes,
  now: Date,
  tokenTargets: TokenTargets<Request>,
): Admission<Request, { readonly kind: ActorKind; readonly gate: AgentGate<AgentLock> }> {
  return async (tx, ctx, request, span) => {
    const kind = await assertActorInWorkspace(tx, ctx);
    await checkTokenTargets(tx, ctx, request, tokenTargets);
    return {
      claimActorId: ctx.actorId,
      open: async () => {
        const lock = await lockAgentSession(tx, ctx, kind, now);
        return { kind, gate: { lock, authorize: authorizeFor(tx, lock, scopes, span) } };
      },
    };
  };
}

async function ritual<Request, Stored, Fresh, Prepared, Extra>(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  write: WriteDescriptionBase<Request, Stored, Prepared>,
  admit: Admission<Request, Extra>,
  run: (env: WriteEnv<Request, Prepared> & Extra) => Promise<WriteEffect<Stored, Fresh>>,
): Promise<WriteOutcome<Stored, Fresh>> {
  const ctx = parseContext(context);
  return withSpan(write.span, spanAttributes(ctx, write.feature), async (span) => {
    const request = write.normalize();
    const key = parseIdempotencyKey(idempotencyKey);
    const hash = requestHash(write.operation, write.hash(request));
    const traceId = resolveTraceId(ctx.traceId, span.spanContext().traceId);
    const prepared = await write.prepare(request, span);
    const refusal: { outcome: WriteOutcome<Stored, Fresh> | null } = { outcome: null };
    try {
      return await inTransaction(db, async (tx): Promise<WriteOutcome<Stored, Fresh>> => {
        const admitted = await admit(tx, ctx, request, span);
        const scope: IdempotencyScope = { workspaceId: ctx.workspaceId, actorId: admitted.claimActorId, operation: write.operation, key };
        const claim = await claimIdempotencyKey(tx, scope, hash, write.storedSchema);
        if (claim.kind === 'replay') {
          write.onReplay?.(claim.response, span);
          return { replayed: true, response: claim.response };
        }
        const extra = await admitted.open();
        const recordActivity = async (entry: ActivityEntry): Promise<void> => {
          await tx.insert(activity).values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            traceId,
            operation: entry.operation,
            itemId: entry.itemId,
            before: entry.before,
            after: entry.after,
            revision: entry.revision,
            sessionId: entry.sessionId,
          });
        };
        const effect = await run({ ...extra, tx, ctx, request, scope, traceId, span, prepared, recordActivity });
        if ('refuse' in effect) {
          refusal.outcome = { replayed: false, response: effect.refuse };
          throw new Error('write refused');
        }
        if ('replay' in effect) {
          await storeResponse(tx, scope, effect.replay);
          return { replayed: true, response: effect.replay };
        }
        await storeResponse(tx, scope, effect.stored);
        return { replayed: false, response: effect.fresh };
      });
    } catch (error) {
      if (refusal.outcome === null) throw error;
      return refusal.outcome;
    }
  });
}

export interface PersonWrite<Normalized extends CanonicalValue, Response> {
  readonly span: SpanName;
  readonly operation: string;
  readonly normalize: () => Normalized;
  readonly responseSchema: z.ZodType<Response>;
  readonly run: (tx: Transaction, ctx: ExecutionContext, request: Normalized, traceId: string | null, span: Span) => Promise<Response>;
}

export async function personWrite<Normalized extends CanonicalValue, Response>(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  write: PersonWrite<Normalized, Response>,
  feature: (typeof FEATURES)[keyof typeof FEATURES],
): Promise<{ response: Response; replayed: boolean }> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: write.span,
    feature,
    operation: write.operation,
    normalize: write.normalize,
    hash: (request) => request,
    storedSchema: write.responseSchema,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request, traceId, span }) => {
      const response = await write.run(tx, ctx, request, traceId, span);
      return { stored: response, fresh: response };
    },
  });
}

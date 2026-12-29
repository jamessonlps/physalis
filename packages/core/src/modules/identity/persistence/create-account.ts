import { ActorId, UserId, WorkspaceId, type Locale } from '@physalis/contracts';
import { activity, actors, users, workspaceMembers, workspaces, type Database } from '@physalis/db';
import { z } from 'zod';
import {
  CREATE_ACCOUNT_OPERATION,
  EMAIL_TAKEN,
  parseCreateAccountInput,
  type CreateAccountInput,
  type CreateAccountResult,
  type NormalizedCreateAccount,
} from '../domain/account.ts';
import { hashPassword } from '../domain/auth.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const InsertedId = z.object({ id: z.uuid() });

export async function createAccount(db: Database, input: CreateAccountInput): Promise<CreateAccountResult> {
  const account = parseCreateAccountInput(input);
  const passwordHash = await hashPassword(account.password);
  return inTransaction(db, (tx) => insertAccount(tx, account, passwordHash));
}

export async function insertAccount(
  tx: Transaction,
  account: Omit<NormalizedCreateAccount, 'password'>,
  passwordHash: string,
  preferences?: { readonly timezone: string; readonly locale: Locale },
): Promise<CreateAccountResult> {
  const [createdUser] = await tx
    .insert(users)
    .values({ email: account.email, passwordHash, ...preferences })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (createdUser === undefined) throw new DomainFailure(EMAIL_TAKEN);
  const userId = UserId.parse(InsertedId.parse(createdUser).id);
  const [createdWorkspace] = await tx.insert(workspaces).values({ name: account.workspaceName }).returning({ id: workspaces.id });
  const workspaceId = WorkspaceId.parse(InsertedId.parse(createdWorkspace).id);
  await tx.insert(workspaceMembers).values({ workspaceId, userId, role: 'owner' });
  const [createdActor] = await tx
    .insert(actors)
    .values({ workspaceId, kind: 'user', userId, name: account.displayName })
    .returning({ id: actors.id });
  const actorId = ActorId.parse(InsertedId.parse(createdActor).id);
  await tx.insert(activity).values({
    workspaceId,
    actorId,
    operation: CREATE_ACCOUNT_OPERATION,
    itemId: null,
    before: null,
    after: { userId, workspaceId },
    revision: null,
    traceId: null,
    sessionId: null,
  });
  return { userId, email: account.email, workspaceId, actorId };
}

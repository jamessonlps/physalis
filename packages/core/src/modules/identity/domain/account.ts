import { EmailAddress, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, StructureName, validation, type UserId, type WorkspaceId, type ActorId } from '@physalis/contracts';
import { z } from 'zod';
import { parseOrFail } from '../../../shared/domain/index.ts';

export const CREATE_ACCOUNT_OPERATION = 'create_account';

const CreateAccountInput = z.object({
  email: EmailAddress,
  displayName: StructureName,
  workspaceName: StructureName,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
});
export type CreateAccountInput = z.input<typeof CreateAccountInput>;
export type NormalizedCreateAccount = z.output<typeof CreateAccountInput>;

export function parseCreateAccountInput(input: unknown): NormalizedCreateAccount {
  return parseOrFail(CreateAccountInput, input);
}

export interface CreateAccountResult {
  readonly userId: UserId;
  readonly email: string;
  readonly workspaceId: WorkspaceId;
  readonly actorId: ActorId;
}

export const EMAIL_TAKEN = validation([{ path: ['email'], code: 'email_taken' }]);

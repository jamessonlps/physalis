import type {
  CreateReminderResponse,
  DeleteReminderResponse,
  MarkNotificationsReadResponse,
  RetryReminderResponse,
} from '@physalis/contracts';

export interface CreateReminderResult {
  readonly response: CreateReminderResponse;
  readonly replayed: boolean;
}

export interface DeleteReminderResult {
  readonly response: DeleteReminderResponse;
  readonly replayed: boolean;
}

export interface RetryReminderResult {
  readonly response: RetryReminderResponse;
  readonly replayed: boolean;
}

export interface MarkNotificationsReadResult {
  readonly response: MarkNotificationsReadResponse;
  readonly replayed: boolean;
}

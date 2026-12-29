export interface CollabLog {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

export function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

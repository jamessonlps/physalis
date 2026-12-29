import type {
  ExecutionContextInput,
  FileResponse,
} from '@physalis/contracts';

import type { DiscardFileResult, OpenedFile } from './results.ts';
import type { UploadFileInput } from './files.ts';

export interface FilesCore {
  uploadFile(context: ExecutionContextInput, input: UploadFileInput): Promise<FileResponse>;
  openFile(context: ExecutionContextInput, fileId: string): Promise<OpenedFile>;
  discardFile(context: ExecutionContextInput, fileId: string, idempotencyKey: string): Promise<DiscardFileResult>;
}

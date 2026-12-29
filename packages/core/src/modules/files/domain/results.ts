import type {
  DiscardFileResponse,
  FileResponse,
} from '@physalis/contracts';

export interface DiscardFileResult {
  readonly response: DiscardFileResponse;
  readonly replayed: boolean;
}

export interface OpenedFile {
  readonly file: FileResponse;
  readonly body: ReadableStream<Uint8Array>;
}

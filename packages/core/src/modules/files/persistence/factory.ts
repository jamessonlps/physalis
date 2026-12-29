import { discardFileOutcome, openFile, uploadFile } from './files.ts';
import type { FilesCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';
import type { ObjectStorage } from './storage/object-storage.ts';

export function createFilesCore({ db, storage }: Pick<CoreDeps, 'db'> & { readonly storage: ObjectStorage | undefined }): FilesCore {
  return {
    uploadFile: (context, input) => uploadFile(db, storage, context, input),
    openFile: (context, fileId) => openFile(db, storage, context, fileId),
    discardFile: (context, fileId, idempotencyKey) => discardFileOutcome(db, context, fileId, idempotencyKey),
  };
}

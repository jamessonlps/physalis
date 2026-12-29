export {
  ADD_ATTACHMENT_OPERATION,
  attachmentDisposition,
  contentDisposition,
  detectFileType,
  encodeExtendedValue,
  FILE_PEEK_BYTES,
  normalizeAddAttachment,
  normalizeRemoveAttachment,
  parseOwnerId,
  REMOVE_ATTACHMENT_OPERATION,
  uploadDeclaredType,
  type UploadFileInput,
} from './domain/files.ts';
export type { FilesCore } from './domain/port.ts';
export { readStorageEnv } from './domain/storage-config.ts';
export type { StorageConfig } from './domain/storage-config.ts';
export { createFilesCore } from './persistence/factory.ts';
export { downloadableFileIds, isOtherPersonChatFile, lockFilesInOrder, markFilesDeletedIfUnlinked } from './persistence/file-access.ts';
export {
  cleanupFiles,
  FILE_DETACHED_RETENTION_DAYS,
  FILE_PENDING_TTL_DEFAULT_MINUTES,
  FileCleanupError,
  workspacesWithCleanableFiles,
} from './persistence/files-cleanup.ts';
export {
  discardFileOutcome,
  finalizePendingFile,
  insertPendingFile,
  markPendingFileDeleted,
  openFile,
  removeObjectQuietly,
  streamUploadFile,
  uploadFile,
  type StreamUploadHooks,
} from './persistence/files.ts';
export { createObjectStorage } from './persistence/storage/object-storage.ts';
export type { ObjectStorage } from './persistence/storage/object-storage.ts';

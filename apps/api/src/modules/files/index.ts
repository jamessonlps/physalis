import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { uploadFileRoute, uploadFileHandler, getFileContentRoute, getFileContentHandler, discardFileRoute, discardFileHandler, listAttachmentsRoute, listAttachmentsHandler, addAttachmentRoute, addAttachmentHandler, removeAttachmentRoute, removeAttachmentHandler } from './routes.ts';

export function registerFilesModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...uploadFileRoute, middleware: session }, uploadFileHandler(deps));
  app.openapi({ ...getFileContentRoute, middleware: session }, getFileContentHandler(deps));
  app.openapi({ ...discardFileRoute, middleware: session }, discardFileHandler(deps));
  app.openapi({ ...listAttachmentsRoute, middleware: session }, listAttachmentsHandler(deps));
  app.openapi({ ...addAttachmentRoute, middleware: session }, addAttachmentHandler(deps));
  app.openapi({ ...removeAttachmentRoute, middleware: session }, removeAttachmentHandler(deps));
}

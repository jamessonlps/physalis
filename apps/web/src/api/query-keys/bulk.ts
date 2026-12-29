import { keysOfFieldCatalog } from './field';
import { keysAffectedByTaskWrite } from './index';
import { keysOfTagCatalog } from './tag';

export function keysAffectedByBulkWrite(workspaceId: string): (readonly unknown[])[] {
  return [...keysAffectedByTaskWrite(workspaceId), ...keysOfTagCatalog(workspaceId), ...keysOfFieldCatalog(workspaceId)];
}

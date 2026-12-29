import { UndoAgentSessionPreview } from '@physalis/contracts';

import { undoableCount } from '../mappers/undo';

export function isUndone(preview: UndoAgentSessionPreview): boolean {
  return undoableCount(preview) === 0 && preview.alreadyUndone > 0;
}

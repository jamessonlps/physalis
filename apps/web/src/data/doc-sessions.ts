import type { DocEditorSession } from '../api/realtime/collab';
import { createDocSessionPool } from '../api/realtime/doc-session-pool';

export const docSessions = createDocSessionPool<DocEditorSession>({
  unloadTarget: () => (typeof window === 'undefined' ? null : window),
});

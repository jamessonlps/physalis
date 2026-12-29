import { errorTypeOf } from '../shared/persistence/index.ts';
import type { JobLog } from './handler.ts';

export function bossErrorListener(log: JobLog): (error: unknown) => void {
  return (error) => {
    log.error({ error_type: errorTypeOf(error) }, 'pg-boss error');
  };
}

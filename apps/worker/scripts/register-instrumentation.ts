import { INSTRUMENTED_MODULES } from '@physalis/telemetry/instrumented-modules';
import { register } from 'import-in-the-middle/register-hooks.mjs';

register({ include: [...INSTRUMENTED_MODULES] });

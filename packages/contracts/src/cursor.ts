import './zod-runtime.ts';
import { z } from 'zod';

export const CURSOR_MAX_LENGTH = 1_000;

export const Cursor = z.string().min(1).max(CURSOR_MAX_LENGTH);

import { z } from 'zod';

export const Microseconds = z.iso.datetime({ precision: 6 }).refine((value) => !value.startsWith('0000'));

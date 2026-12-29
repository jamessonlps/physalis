import { ByeEvent, ChangeEvent, ReadyEvent, ResyncEvent } from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

const [readyEvent, changeEvent, resyncEvent, byeEvent] = [
  ReadyEvent.extend({}).openapi('LiveReadyEvent'),
  ChangeEvent.extend({}).openapi('LiveChangeEvent'),
  ResyncEvent.extend({}).openapi('LiveResyncEvent'),
  ByeEvent.extend({}).openapi('LiveByeEvent'),
];

export const LiveEventDataSchema = z.union([readyEvent, changeEvent, resyncEvent, byeEvent]).openapi('LiveEventData');

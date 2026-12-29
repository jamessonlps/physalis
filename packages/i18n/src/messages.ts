import type english from './en/index.ts';

export type Messages = ReturnType<typeof english>;

export type PartialMessages = { [Area in keyof Messages]?: Partial<Messages[Area]> };

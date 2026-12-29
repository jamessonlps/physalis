import { ListArchivedDocsInput, notFound, validation, type DocRef } from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedDocCursorKey } from './cursor.ts';
import { docRefFrom, parseDocLocator, type DocLocator } from './docs.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { escapeLike } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { hasNul } from '../../../shared/domain/index.ts';

export const RESTORE_DOC_OPERATION = 'restore_doc';

export const DOC_NOT_ARCHIVED = 'not_archived';
export const DOC_LOCATION_ARCHIVED = 'location_archived';

export type NormalizedRestoreDoc = { readonly doc: string };

export function normalizeRestoreDocInput(doc: unknown): NormalizedRestoreDoc {
  const locator = parseDocLocator(parseOrFail(z.string(), doc, ['doc']));
  return { doc: locator.by === 'id' ? locator.id : locator.ref };
}

export function restoreDocLocator(request: NormalizedRestoreDoc): DocLocator {
  return parseDocLocator(request.doc);
}

export function planRestoreDoc<Row extends { readonly archivedAt: Date | null }>(found: Row | undefined): Row & { readonly archivedAt: Date } {
  if (found === undefined) throw new DomainFailure(notFound('doc'));
  if (found.archivedAt === null) throw new DomainFailure(validation([{ path: ['doc'], code: DOC_NOT_ARCHIVED }]));
  return { ...found, archivedAt: found.archivedAt };
}

export function locationArchivedFailure(): DomainFailure {
  return new DomainFailure(validation([{ path: ['doc'], code: DOC_LOCATION_ARCHIVED }]));
}

export const LIST_ARCHIVED_DOCS_OPERATION = 'list_archived_docs';

export interface ArchivedDocSearch {
  readonly exactRef: DocRef | null;
  readonly likeText: string;
}

export interface NormalizedListArchivedDocs {
  readonly search: ArchivedDocSearch | null;
  readonly limit: number;
  readonly after: ArchivedDocCursorKey | null;
  readonly queryHash: string;
}

export function normalizeListArchivedDocsInput(value: unknown): NormalizedListArchivedDocs {
  const parsed = parseOrFail(ListArchivedDocsInput, value);
  const q = (parsed.q ?? '').normalize('NFC');
  if (hasNul(q)) throw new DomainFailure(validation([{ path: ['q'], code: 'invalid_character' }]));
  const queryHash = requestHash(LIST_ARCHIVED_DOCS_OPERATION, { q: q === '' ? null : q });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, ArchivedDocCursorKey);
  return { search: q === '' ? null : { exactRef: docRefFrom(q), likeText: escapeLike(q) }, limit: parsed.limit, after, queryHash };
}

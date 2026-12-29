import { S3DestinationConfig } from '@physalis/contracts';
import type { BackupErrorCode } from '@physalis/contracts';
import type { DestinationObject } from './destination.ts';
import { BackupError, errnoCode } from './errors.ts';

export type S3Failure =
  | { kind: 'response'; status: number; code: string | undefined }
  | { kind: 'exception'; name: string; code: string | undefined };

const BY_S3_CODE = new Map<string, BackupErrorCode>([
  ['InvalidAccessKeyId', 'invalid_credentials'],
  ['SignatureDoesNotMatch', 'invalid_credentials'],
  ['InvalidToken', 'invalid_credentials'],
  ['ExpiredToken', 'invalid_credentials'],
  ['TokenRefreshRequired', 'invalid_credentials'],
  ['AuthorizationHeaderMalformed', 'invalid_credentials'],
  ['NoSuchBucket', 'bucket_not_found'],
  ['NoSuchKey', 'backup_not_found'],
  ['AccessDenied', 'access_denied'],
  ['AllAccessDisabled', 'access_denied'],
  ['AccountProblem', 'access_denied'],
  ['RequestTimeout', 'timeout'],
  ['BadDigest', 'checksum_mismatch'],
  ['XAmzContentSHA256Mismatch', 'checksum_mismatch'],
]);

const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_CODES = new Set<string | undefined>(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

export function classifyS3Failure(failure: S3Failure): BackupErrorCode {
  if (failure.kind === 'exception') {
    return TIMEOUT_NAMES.has(failure.name) || TIMEOUT_CODES.has(failure.code) ? 'timeout' : 'network_error';
  }
  const byCode = BY_S3_CODE.get(failure.code ?? '');
  if (byCode !== undefined) return byCode;
  if (failure.status === 401) return 'invalid_credentials';
  if (failure.status === 403) return 'access_denied';
  if (failure.status === 408 || failure.status === 504) return 'timeout';
  return 'unexpected_response';
}

export function describeThrown(error: unknown): S3Failure {
  if (!(error instanceof Error)) return { kind: 'exception', name: 'unknown', code: undefined };
  return { kind: 'exception', name: error.name, code: errnoCode(error.cause) ?? errnoCode(error) };
}

export function failureFromThrown(error: unknown): BackupError {
  return error instanceof BackupError ? error : new BackupError(classifyS3Failure(describeThrown(error)));
}

export function expectSame(actual: string | null, expected: string, code: BackupErrorCode): void {
  if (actual !== expected) throw new BackupError(code);
}

export function parseS3Config(config: S3DestinationConfig): S3DestinationConfig {
  const parsed = S3DestinationConfig.safeParse(config);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.map(String).join('.'));
    throw new TypeError(`S3 configuration is invalid: ${fields.join(', ')}`);
  }
  return parsed.data;
}

export function s3Url(config: S3DestinationConfig, key: string, query: Readonly<Record<string, string>> = {}): string {
  const endpoint = new URL(config.endpoint);
  const path = key === '' ? '' : `/${key.split('/').map(encodeURIComponent).join('/')}`;
  const url = config.forcePathStyle
    ? new URL(`${endpoint.origin}/${config.bucket}${path}`)
    : new URL(`${endpoint.protocol}//${config.bucket}.${endpoint.host}${path === '' ? '/' : path}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
}

export function listQuery(prefix: string, pageSize: number, continuationToken: string | undefined): Record<string, string> {
  const query: Record<string, string> = { 'list-type': '2', prefix, 'max-keys': String(pageSize) };
  if (continuationToken !== undefined) query['continuation-token'] = continuationToken;
  return query;
}

const NAMED_ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

export function decodeXmlText(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (entity: string, body: string) => {
    if (body.startsWith('#')) {
      const point = body.startsWith('#x') ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }
    return NAMED_ENTITIES.get(body) ?? entity;
  });
}

function element(xml: string, tag: string, from = 0): { text: string; end: number } | undefined {
  const open = `<${tag}>`;
  const start = xml.indexOf(open, from);
  if (start < 0) return undefined;
  const close = xml.indexOf(`</${tag}>`, start + open.length);
  if (close < 0) return undefined;
  return { text: xml.slice(start + open.length, close), end: close + tag.length + 3 };
}

export function parseS3ErrorCode(xml: string): string | undefined {
  const error = element(xml, 'Error');
  if (error === undefined) return undefined;
  const code = element(error.text, 'Code');
  return code === undefined ? undefined : decodeXmlText(code.text);
}

export interface ListPage {
  objects: { key: string; sizeBytes: number }[];
  nextContinuationToken: string | undefined;
}

export function parseListObjectsV2(xml: string): ListPage | undefined {
  if (!xml.includes('<ListBucketResult')) return undefined;
  const truncated = element(xml, 'IsTruncated')?.text;
  if (truncated !== 'true' && truncated !== 'false') return undefined;
  const objects: ListPage['objects'] = [];
  for (let contents = element(xml, 'Contents'); contents !== undefined; contents = element(xml, 'Contents', contents.end)) {
    const key = element(contents.text, 'Key');
    const size = element(contents.text, 'Size')?.text ?? '';
    if (key === undefined || !/^\d{1,15}$/.test(size)) return undefined;
    objects.push({ key: decodeXmlText(key.text), sizeBytes: Number(size) });
  }
  if (xml.split('<Contents>').length - 1 !== objects.length) return undefined;
  if (truncated === 'false') return { objects, nextContinuationToken: undefined };
  const token = element(xml, 'NextContinuationToken');
  return token === undefined || token.text === '' ? undefined : { objects, nextContinuationToken: decodeXmlText(token.text) };
}

export function objectsUnderPrefix(objects: ListPage['objects'], prefix: string): DestinationObject[] {
  return objects
    .filter((object) => object.key.startsWith(prefix) && object.key.length > prefix.length && !object.key.slice(prefix.length).includes('/'))
    .map((object) => ({ name: object.key.slice(prefix.length), sizeBytes: object.sizeBytes }));
}

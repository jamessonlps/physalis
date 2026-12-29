import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const ID_KINDS = [
  'workspace',
  'space',
  'folder',
  'list',
  'otherList',
  'status',
  'otherStatus',
  'activeStatus',
  'task',
  'parentTask',
  'beforeTask',
  'afterTask',
  'actor',
  'agent',
  'freeAgent',
  'token',
  'session',
  'endedSession',
  'tag',
  'doc',
  'reminder',
  'notification',
  'comment',
  'checklist',
  'checklistItem',
  'field',
  'option',
  'view',
  'archivedTask',
  'deletableTask',
  'trashedTask',
  'purgeableTask',
  'archivedDoc',
  'archivableDoc',
  'deletableDoc',
  'trashedDoc',
  'purgeableDoc',
  'link',
  'file',
  'attachment',
  'plan',
  'import',
  'importNote',
  'goldenCandidate',
  'conversation',
  'chatMessage',
  'chatProposal',
  'failedReminder',
  'versionedDoc',
  'docVersion',
  'currentDocVersion',
  'docRestore',
  'linkableDoc',
  'docLink',
  'pullRequest',
] as const;
export type IdKind = (typeof ID_KINDS)[number];

export class IdRef {
  readonly kind: IdKind;
  readonly location: string;

  constructor(kind: IdKind, location: string) {
    this.kind = kind;
    this.location = location;
  }
}

export type Skeleton = string | number | boolean | null | IdRef | readonly Skeleton[] | { readonly [key: string]: Skeleton };

export class GenerationError extends Error {
  override readonly name = 'GenerationError';
}

export interface RequestSkeleton {
  readonly path: Readonly<Record<string, Skeleton>>;
  readonly query: Readonly<Record<string, Skeleton>>;
  readonly body: Skeleton | undefined;
  readonly idempotent: boolean;
}

export interface RouteCase {
  readonly route: string;
  readonly method: string;
  readonly path: string;
  readonly variant: number;
  readonly request: RequestSkeleton;
}

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

function objectAt(value: unknown, what: string): JsonObject {
  if (!isObject(value)) throw new GenerationError(`${what} is not an object in the document`);
  return value;
}

function stringsAt(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function readOpenApiDocument(): JsonObject {
  const parsed: unknown = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
  return objectAt(parsed, 'the document');
}

const PATH_KINDS: Readonly<Record<string, IdKind>> = {
  workspaceId: 'workspace',
  task: 'task',
  listId: 'list',
  spaceId: 'space',
  folderId: 'folder',
  connectionId: 'token',
  sessionId: 'session',
  tagId: 'tag',
  doc: 'doc',
  reminderId: 'reminder',
  notificationId: 'notification',
  commentId: 'comment',
  checklistId: 'checklist',
  itemId: 'checklistItem',
  fieldId: 'field',
  linkId: 'link',
  viewId: 'view',
  fileId: 'file',
  ownerId: 'task',
  attachmentId: 'attachment',
  planId: 'plan',
  importId: 'import',
  noteId: 'importNote',
  candidateId: 'goldenCandidate',
  conversationId: 'conversation',
  messageId: 'chatMessage',
  proposalId: 'chatProposal',
  statusId: 'status',
  versionId: 'docVersion',
  operationId: 'docRestore',
  pullRequestId: 'pullRequest',
};

const FIELD_KINDS: Readonly<Record<string, IdKind>> = {
  listId: 'list',
  list: 'list',
  spaceId: 'space',
  folderId: 'folder',
  parentFolderId: 'folder',
  statusId: 'status',
  targetStatusId: 'status',
  beforeStatusId: 'status',
  afterStatusId: 'status',
  taskId: 'task',
  parentTaskId: 'parentTask',
  beforeTaskId: 'beforeTask',
  afterTaskId: 'afterTask',
  assigneeActorId: 'actor',
  assignee: 'actor',
  agentActorId: 'freeAgent',
  connectionId: 'token',
  actorId: 'agent',
  tagIds: 'tag',
  tag: 'tag',
  itemIds: 'checklistItem',
  listIds: 'list',
  fileId: 'file',
};

const STRUCTURE_KINDS: Readonly<Record<string, IdKind>> = { space: 'space', folder: 'folder', list: 'list' };

const SAMPLE_TEXT = 'Isolation between workspaces';

class Generator {
  private readonly document: JsonObject;

  constructor(document: JsonObject) {
    this.document = document;
  }

  private resolve(schema: unknown): JsonObject {
    const object = objectAt(schema, 'o schema');
    const ref = object['$ref'];
    if (typeof ref !== 'string') return object;
    const name = ref.split('/').pop() ?? '';
    const components = objectAt(objectAt(this.document['components'], 'components')['schemas'], 'components.schemas');
    return this.resolve(components[name]);
  }

  private branches(schema: JsonObject): unknown[] | undefined {
    const union = schema['oneOf'] ?? schema['anyOf'];
    return Array.isArray(union) ? union : undefined;
  }

  private typeOf(schema: JsonObject): string | undefined {
    const type = schema['type'];
    if (typeof type === 'string') return type;
    const nonNull = stringsAt(type).find((item) => item !== 'null');
    return nonNull ?? (isObject(schema['properties']) ? 'object' : undefined);
  }

  private isUuid(schema: JsonObject): boolean {
    return this.typeOf(schema) === 'string' && schema['format'] === 'uuid';
  }

  hasId(raw: unknown): boolean {
    const schema = this.resolve(raw);
    if (this.isUuid(schema)) return true;
    const branches = this.branches(schema);
    if (branches !== undefined) return branches.some((branch) => this.hasId(branch));
    if (schema['items'] !== undefined) return this.hasId(schema['items']);
    const properties = schema['properties'];
    return isObject(properties) && Object.values(properties).some((property) => this.hasId(property));
  }

  values(raw: unknown, location: string, name: string, structureKind: IdKind | undefined): Skeleton[] {
    const schema = this.resolve(raw);
    const branches = this.branches(schema);
    if (branches !== undefined) return branches.flatMap((branch) => this.values(branch, location, name, structureKind));
    const type = this.typeOf(schema);
    if (this.isUuid(schema)) {
      const kind = name === 'id' ? structureKind : FIELD_KINDS[name];
      if (kind === undefined) throw new GenerationError(`do not know which id goes in ${location}`);
      return [new IdRef(kind, location)];
    }
    if (type === 'object') return this.objectValues(schema, location);
    if (type === 'array') {
      const minItems = schema['minItems'];
      if (typeof minItems === 'number' && minItems > 1) throw new GenerationError(`${location} asks for ${String(minItems)} items`);
      return this.values(schema['items'], `${location}[0]`, name, structureKind).map((item) => [item]);
    }
    if (type === 'string') return [this.text(schema, location)];
    if (type === 'integer' || type === 'number') return [Math.max(typeof schema['minimum'] === 'number' ? schema['minimum'] : 1, 1)];
    if (type === 'boolean') return [false];
    if (type === 'null') return [null];
    throw new GenerationError(`unknown type in ${location}`);
  }

  private text(schema: JsonObject, location: string): string {
    const options = stringsAt(schema['enum']);
    const [first] = options;
    if (first !== undefined) return first;
      const byFormat: Readonly<Record<string, string>> = { date: '2026-11-11', 'date-time': '2026-11-11T12:00:00.000Z', uri: 'https://s3.example.test' };
    const format = schema['format'];
    if (format === 'date' && location.endsWith('.weekStart')) return '2026-11-08';
    if (typeof format === 'string' && byFormat[format] !== undefined) return byFormat[format];
    if (schema['pattern'] !== undefined) throw new GenerationError(`${location} has a pattern that the generator does not fill`);
    const maxLength = typeof schema['maxLength'] === 'number' ? schema['maxLength'] : SAMPLE_TEXT.length;
    return SAMPLE_TEXT.slice(0, maxLength);
  }

  private objectValues(schema: JsonObject, location: string): Skeleton[] {
    const properties = isObject(schema['properties']) ? schema['properties'] : {};
    const required = new Set(stringsAt(schema['required']));
    const kindValue = isObject(properties['kind']) ? stringsAt(this.resolve(properties['kind'])['enum'])[0] : undefined;
    const structureKind = kindValue === undefined ? undefined : STRUCTURE_KINDS[kindValue];
    const fields = Object.entries(properties)
      .filter(([name, property]) => required.has(name) || this.hasId(property))
      .map(([name, property]) => ({ name, options: this.values(property, `${location}.${name}`, name, structureKind) }));
    return combine(fields);
  }
}

function combine(fields: readonly { readonly name: string; readonly options: readonly Skeleton[] }[]): Skeleton[] {
  const base = Object.fromEntries(fields.map(({ name, options }) => [name, options[0] ?? null]));
  const variants = fields.flatMap(({ name, options }) => options.slice(1).map((option) => ({ ...base, [name]: option })));
  return [base, ...variants];
}

export interface GenerationFailure {
  readonly route: string;
  readonly reason: string;
}

export interface RouteCaseOptions {
  readonly include: (path: string) => boolean;
  readonly examples: Readonly<Record<string, readonly Skeleton[]>>;
  readonly queries?: Readonly<Record<string, readonly Skeleton[]>>;
  readonly pathKinds: Readonly<Record<string, Readonly<Record<string, IdKind>>>>;
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

export function documentRoutes(document: JsonObject, include: (path: string) => boolean): string[] {
  return Object.entries(objectAt(document['paths'], 'paths'))
    .filter(([path]) => include(path))
    .flatMap(([path, operations]) => HTTP_METHODS.filter((method) => objectAt(operations, path)[method] !== undefined).map((method) => `${method.toUpperCase()} ${path}`));
}

export function routeCases(document: JsonObject, options: RouteCaseOptions): { cases: RouteCase[]; failures: GenerationFailure[] } {
  const generator = new Generator(document);
  const cases: RouteCase[] = [];
  const failures: GenerationFailure[] = [];
  for (const [path, rawOperations] of Object.entries(objectAt(document['paths'], 'paths'))) {
    if (!options.include(path)) continue;
    const operations = objectAt(rawOperations, path);
    for (const method of HTTP_METHODS) {
      if (operations[method] === undefined) continue;
      const route = `${method.toUpperCase()} ${path}`;
      try {
        const requests = requestsOf(generator, objectAt(operations[method], route), route, options);
        requests.forEach((request, variant) => cases.push({ route, method: method.toUpperCase(), path, variant, request }));
      } catch (error) {
        if (!(error instanceof GenerationError)) throw error;
        failures.push({ route, reason: error.message });
      }
    }
  }
  return { cases, failures };
}

function requestsOf(generator: Generator, operation: JsonObject, route: string, options: RouteCaseOptions): RequestSkeleton[] {
  const parameters = Array.isArray(operation['parameters']) ? operation['parameters'].map((parameter) => objectAt(parameter, route)) : [];
  const path: Record<string, Skeleton> = {};
  const queryFields: { name: string; options: Skeleton[] }[] = [];
  let idempotent = false;
  for (const parameter of parameters) {
    const name = String(parameter['name']);
    if (parameter['in'] === 'path') {
      const kind = options.pathKinds[route]?.[name] ?? PATH_KINDS[name];
      if (kind === undefined) throw new GenerationError(`do not know which id goes in the path parameter ${name}`);
      path[name] = new IdRef(kind, `path.${name}`);
    } else if (parameter['in'] === 'header') {
      if (name !== 'idempotency-key') throw new GenerationError(`unknown header: ${name}`);
      idempotent = true;
    } else if (parameter['required'] === true || generator.hasId(parameter['schema'])) {
      queryFields.push({ name, options: generator.values(parameter['schema'], `query.${name}`, name, undefined) });
    }
  }
  const queries = (options.queries?.[route] ?? combine(queryFields)).map((query) => (isSkeletonRecord(query) ? query : {}));
  const bodySchema = isObject(operation['requestBody'])
    ? objectAt(objectAt(objectAt(operation['requestBody'], route)['content'], route)['application/json'], route)['schema']
    : undefined;
  const bodies: readonly (Skeleton | undefined)[] =
    bodySchema === undefined ? [undefined] : (options.examples[route] ?? generator.values(bodySchema, 'body', 'body', undefined));
  const [firstQuery = {}, ...otherQueries] = queries;
  const [firstBody, ...otherBodies] = bodies;
  return [
    { path, query: firstQuery, body: firstBody, idempotent },
    ...otherQueries.map((query) => ({ path, query, body: firstBody, idempotent })),
    ...otherBodies.map((body) => ({ path, query: firstQuery, body, idempotent })),
  ];
}

function isSkeletonList(value: Skeleton): value is readonly Skeleton[] {
  return Array.isArray(value);
}

function isSkeletonRecord(value: Skeleton): value is { readonly [key: string]: Skeleton } {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof IdRef);
}

export function idSlots(request: RequestSkeleton): IdRef[] {
  const collect = (value: Skeleton | undefined): IdRef[] => {
    if (value instanceof IdRef) return [value];
    if (value !== undefined && isSkeletonList(value)) return value.flatMap(collect);
    if (value !== undefined && isSkeletonRecord(value)) return Object.values(value).flatMap(collect);
    return [];
  };
  return [...Object.values(request.path), ...Object.values(request.query), request.body].flatMap(collect);
}

function fill(value: Skeleton, resolve: (ref: IdRef) => string): unknown {
  if (value instanceof IdRef) return resolve(value);
  if (isSkeletonList(value)) return value.map((item) => fill(item, resolve));
  if (isSkeletonRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, resolve)]));
  return value;
}

export function renderRequest(routeCase: RouteCase, resolve: (ref: IdRef) => string, sessionToken: string): { url: string; init: RequestInit } {
  const { request } = routeCase;
  const url = routeCase.path.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = request.path[name];
    return encodeURIComponent(String(value === undefined ? '' : fill(value, resolve)));
  });
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(request.query)) {
    const filled = fill(value, resolve);
    for (const item of Array.isArray(filled) ? filled : [filled]) search.append(name, String(item));
  }
  const query = search.size === 0 ? '' : `?${search.toString()}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${sessionToken}`,
    ...(request.idempotent ? { 'Idempotency-Key': `isolation-${randomUUID()}` } : {}),
    ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
  };
  return {
    url: `${url}${query}`,
    init: { method: routeCase.method, headers, ...(request.body === undefined ? {} : { body: JSON.stringify(fill(request.body, resolve)) }) },
  };
}

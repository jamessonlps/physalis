import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { S3DestinationConfig } from '@physalis/contracts';
import { AwsClient } from 'aws4fetch';
import { finishDownload, sha256File, sha256Range, writeFileFrom } from '../chunks.ts';
import { assertObjectName, checkFailure, probeName } from '../destination.ts';
import type { BackupDestination, DestinationCheck, DestinationObject, GetOptions, TransferredFile } from '../destination.ts';
import { BackupError } from '../errors.ts';
import { PARTIAL_SUFFIX } from '../file-format.ts';
import { completeMultipartBody, completeMultipartFailure, parseUploadId, planParts, resolveMultipartOptions, usesMultipart } from '../s3-multipart.ts';
import type { MultipartOptions, ResolvedMultipartOptions, UploadedPart } from '../s3-multipart.ts';
import {
  classifyS3Failure,
  expectSame,
  failureFromThrown,
  listQuery,
  objectsUnderPrefix,
  parseListObjectsV2,
  parseS3Config,
  parseS3ErrorCode,
  s3Url,
} from '../s3-protocol.ts';

export interface S3DestinationOptions extends MultipartOptions {
  requestTimeoutMs?: number;
  transferTimeoutMs?: number;
  listPageSize?: number;
}

interface SendInit {
  method: 'GET' | 'PUT' | 'POST' | 'HEAD' | 'DELETE';
  headers?: Record<string, string>;
  body?: ReadableStream<Uint8Array> | Buffer;
}

function ignore(): void {
}

export class S3Destination implements BackupDestination {
  readonly #config: S3DestinationConfig;
  readonly #client: AwsClient;
  readonly #requestTimeoutMs: number;
  readonly #transferTimeoutMs: number;
  readonly #listPageSize: number;
  readonly #multipart: ResolvedMultipartOptions;

  constructor(config: S3DestinationConfig, options: S3DestinationOptions = {}) {
    this.#config = parseS3Config(config);
    this.#client = new AwsClient({
      accessKeyId: this.#config.accessKeyId,
      secretAccessKey: this.#config.secretAccessKey,
      service: 's3',
      region: this.#config.region,
      retries: 0,
    });
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.#transferTimeoutMs = options.transferTimeoutMs ?? 30 * 60_000;
    this.#listPageSize = options.listPageSize ?? 1000;
    this.#multipart = resolveMultipartOptions(options);
  }

  async put(name: string, localPath: string): Promise<TransferredFile> {
    assertObjectName(name);
    const sizeBytes = (await stat(localPath)).size;
    const sha256 = await sha256File(localPath);
    if (usesMultipart(sizeBytes, this.#multipart.thresholdBytes)) await this.#putMultipart(name, localPath, sizeBytes);
    else await this.#putBody(name, Readable.toWeb(createReadStream(localPath)), sizeBytes, sha256);
    return { sizeBytes, sha256 };
  }

  async get(name: string, localOutputPath: string, options: GetOptions = {}): Promise<TransferredFile> {
    assertObjectName(name);
    const response = await this.#call(() => this.#send(this.#key(name), { method: 'GET' }, this.#transferTimeoutMs));
    if (response.body === null) throw new BackupError('unexpected_response');
    const partial = `${localOutputPath}${PARTIAL_SUFFIX}`;
    const read = await writeFileFrom(partial, this.#classified(response.body));
    return finishDownload(partial, localOutputPath, read, options.expectedSha256);
  }

  async list(): Promise<DestinationObject[]> {
    const objects: DestinationObject[] = [];
    let token: string | undefined;
    do {
      const page = await this.#listPage(token, this.#listPageSize);
      objects.push(...objectsUnderPrefix(page.objects, this.#config.prefix));
      token = page.nextContinuationToken;
    } while (token !== undefined);
    return objects;
  }

  async delete(name: string): Promise<void> {
    assertObjectName(name);
    await this.#call(async () => {
      const response = await this.#send(this.#key(name), { method: 'DELETE' }, this.#requestTimeoutMs);
      await response.arrayBuffer();
    });
  }

  async check(): Promise<DestinationCheck> {
    const name = probeName();
    const content = Buffer.from(`physalis ${name}\n`);
    const sha256 = createHash('sha256').update(content).digest('hex');
    try {
      await this.#listPage(undefined, 1);
      await this.#putBody(name, content, content.length, sha256);
      const head = await this.#call(() => this.#send(this.#key(name), { method: 'HEAD' }, this.#requestTimeoutMs));
      expectSame(head.headers.get('content-length'), String(content.length), 'checksum_mismatch');
      const read = await this.#call(async () => {
        const response = await this.#send(this.#key(name), { method: 'GET' }, this.#requestTimeoutMs);
        return Buffer.from(await response.arrayBuffer());
      });
      expectSame(createHash('sha256').update(read).digest('hex'), sha256, 'checksum_mismatch');
      await this.delete(name);
      return { ok: true };
    } catch (error) {
      await this.delete(name).catch(ignore);
      return checkFailure(error);
    }
  }

  #key(name: string): string {
    return s3Url(this.#config, `${this.#config.prefix}${name}`);
  }

  async #putBody(name: string, body: ReadableStream<Uint8Array> | Buffer, sizeBytes: number, sha256: string): Promise<void> {
    await this.#call(async () => {
      const headers = { 'content-length': String(sizeBytes), 'x-amz-content-sha256': sha256 };
      const response = await this.#send(this.#key(name), { method: 'PUT', headers, body }, this.#transferTimeoutMs);
      await response.arrayBuffer();
    });
  }

  async #putMultipart(name: string, localPath: string, sizeBytes: number): Promise<void> {
    const key = this.#key(name);
    const uploadId = await this.#initiateUpload(name);
    try {
      const uploaded: UploadedPart[] = [];
      for (const part of planParts(sizeBytes, this.#multipart.partBytes).parts) {
        const length = part.end - part.start + 1;
        const partSha256 = await sha256Range(localPath, part.start, part.end);
        const url = s3Url(this.#config, `${this.#config.prefix}${name}`, { partNumber: String(part.number), uploadId });
        const etag = await this.#call(async () => {
          const body = Readable.toWeb(createReadStream(localPath, { start: part.start, end: part.end }));
          const headers = { 'content-length': String(length), 'x-amz-content-sha256': partSha256 };
          const response = await this.#send(url, { method: 'PUT', headers, body }, this.#transferTimeoutMs);
          await response.arrayBuffer();
          return response.headers.get('etag');
        });
        if (etag === null || etag === '') throw new BackupError('unexpected_response');
        uploaded.push({ number: part.number, etag });
      }
      await this.#completeUpload(name, uploadId, uploaded);
      const head = await this.#call(() => this.#send(key, { method: 'HEAD' }, this.#requestTimeoutMs));
      expectSame(head.headers.get('content-length'), String(sizeBytes), 'checksum_mismatch');
    } catch (error) {
      await this.#abortUpload(name, uploadId);
      throw error;
    }
  }

  async #initiateUpload(name: string): Promise<string> {
    const xml = await this.#call(async () => {
      const response = await this.#send(s3Url(this.#config, `${this.#config.prefix}${name}`, { uploads: '' }), { method: 'POST' }, this.#requestTimeoutMs);
      return response.text();
    });
    const uploadId = parseUploadId(xml);
    if (uploadId === undefined) throw new BackupError('unexpected_response');
    return uploadId;
  }

  async #completeUpload(name: string, uploadId: string, parts: readonly UploadedPart[]): Promise<void> {
    const body = Buffer.from(completeMultipartBody(parts));
    const headers = { 'content-type': 'application/xml', 'x-amz-content-sha256': createHash('sha256').update(body).digest('hex') };
    const xml = await this.#call(async () => {
      const response = await this.#send(s3Url(this.#config, `${this.#config.prefix}${name}`, { uploadId }), { method: 'POST', headers, body }, this.#requestTimeoutMs);
      return response.text();
    });
    const failure = completeMultipartFailure(xml);
    if (failure !== undefined) throw new BackupError(failure);
  }

  async #abortUpload(name: string, uploadId: string): Promise<void> {
    await this.#call(async () => {
      const response = await this.#send(s3Url(this.#config, `${this.#config.prefix}${name}`, { uploadId }), { method: 'DELETE' }, this.#requestTimeoutMs);
      await response.arrayBuffer();
    }).catch(ignore);
  }

  async #listPage(token: string | undefined, pageSize: number): Promise<NonNullable<ReturnType<typeof parseListObjectsV2>>> {
    const xml = await this.#call(async () => {
      const url = s3Url(this.#config, '', listQuery(this.#config.prefix, pageSize, token));
      const response = await this.#send(url, { method: 'GET' }, this.#requestTimeoutMs);
      return response.text();
    });
    const page = parseListObjectsV2(xml);
    if (page === undefined) throw new BackupError('unexpected_response');
    return page;
  }

  async #send(url: string, init: SendInit, timeoutMs: number): Promise<Response> {
    const request = await this.#client.sign(url, init);
    const response = await fetch(request, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) return response;
    const code = parseS3ErrorCode(await response.text());
    throw new BackupError(classifyS3Failure({ kind: 'response', status: response.status, code }));
  }

  async #call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw failureFromThrown(error);
    }
  }

  async *#classified(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
    try {
      for await (const chunk of body) yield chunk;
    } catch (error) {
      throw failureFromThrown(error);
    }
  }
}

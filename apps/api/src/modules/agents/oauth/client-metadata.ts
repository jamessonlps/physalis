import { CLIENT_METADATA_MAX_BYTES, CLIENT_METADATA_TIMEOUT_MS, isClientMetadataUrl, isPublicAddress } from '@physalis/core';
import type { LookupAddress, LookupOptions } from 'node:dns';
import type { IncomingHttpHeaders, RequestOptions } from 'node:http';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import type { ClientMetadataFetch, ClientMetadataFetcher } from '../../../platform/deps.ts';

export type MetadataResponse = Readable & { readonly statusCode?: number | undefined; readonly headers: IncomingHttpHeaders };

export interface MetadataRequest {
  on(event: 'error', listener: (error: Error) => void): unknown;
  end(): unknown;
  destroy(error?: Error): unknown;
}

export interface ClientMetadataFetchDeps {
  readonly lookup: (hostname: string, options: { readonly all: true }, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;
  readonly request: (url: URL, options: RequestOptions, callback: (response: MetadataResponse) => void) => MetadataRequest;
}

const FAILED: ClientMetadataFetch = { ok: false };

export function publicOnlyLookup(lookup: ClientMetadataFetchDeps['lookup']): LookupFunction {
  return (hostname: string, options: LookupOptions, callback) => {
    lookup(hostname, { all: true }, (error, addresses) => {
      const [first] = addresses;
      if (error !== null || first === undefined || !addresses.every((entry) => isPublicAddress(entry.address))) {
        callback(error ?? new Error('address_not_public'), '', 0);
        return;
      }
      if (options.all === true) callback(null, addresses);
      else callback(null, first.address, first.family);
    });
  };
}

export function createClientMetadataFetcher(deps: ClientMetadataFetchDeps): ClientMetadataFetcher {
  const lookup = publicOnlyLookup(deps.lookup);
  return {
    fetch: (url) =>
      new Promise<ClientMetadataFetch>((resolve) => {
        if (!isClientMetadataUrl(url)) {
          resolve(FAILED);
          return;
        }
        let settled = false;
        const finish = (result: ClientMetadataFetch) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };
        const request = deps.request(new URL(url), { method: 'GET', headers: { Accept: 'application/json' }, lookup }, (response) => {
          if (response.statusCode !== 200) {
            finish(FAILED);
            request.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > CLIENT_METADATA_MAX_BYTES) {
              finish(FAILED);
              request.destroy();
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', () => {
            finish(FAILED);
          });
          response.on('end', () => {
            finish(parsedDocument(Buffer.concat(chunks).toString('utf8'), response.headers['cache-control'] ?? null));
          });
        });
        const timer = setTimeout(() => {
          finish(FAILED);
          request.destroy();
        }, CLIENT_METADATA_TIMEOUT_MS);
        request.on('error', () => {
          finish(FAILED);
        });
        request.end();
      }),
  };
}

function parsedDocument(text: string, cacheControl: string | null): ClientMetadataFetch {
  try {
    const document: unknown = JSON.parse(text);
    return { ok: true, document, cacheControl };
  } catch {
    return FAILED;
  }
}

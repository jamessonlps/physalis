import { OAUTH_METADATA_CACHE_MAX_SECONDS, OauthClientMetadataDocument } from '@physalis/contracts';
import { isIP } from 'node:net';
import { isAcceptableRedirectUri } from './oauth.ts';

export const CLIENT_METADATA_TIMEOUT_MS = 5000;

export const CLIENT_METADATA_MAX_BYTES = 5 * 1024;

export function isClientMetadataUrl(clientId: string): boolean {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    isIP(url.hostname.replace(/^\[(.*)\]$/, '$1')) === 0 &&
    url.pathname !== '/' && !clientId.includes('#') && url.username === '' && url.password === '' && clientId.length <= 2000
  );
}

function ipv4Value(address: string): number {
  return address.split('.').reduce((value, part) => value * 256 + Number(part), 0);
}

function isPublicIpv4(value: number): boolean {
  const a = Math.floor(value / 2 ** 24);
  const b = Math.floor(value / 2 ** 16) % 256;
  const c = Math.floor(value / 2 ** 8) % 256;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  return !(a === 203 && b === 0 && c === 113);
}

function groupsOf(part: string): string[] {
  return part === '' ? [] : part.split(':');
}

function ipv6Value(address: string): bigint {
  let text = address.toLowerCase();
  const tail = /\d+\.\d+\.\d+\.\d+$/.exec(text);
  if (tail !== null) {
    const value = ipv4Value(tail[0]);
    text = `${text.slice(0, -tail[0].length)}${Math.floor(value / 2 ** 16).toString(16)}:${(value % 2 ** 16).toString(16)}`;
  }
  const gap = text.indexOf('::');
  const groups =
    gap === -1
      ? text.split(':')
      : (() => {
          const left = groupsOf(text.slice(0, gap));
          const right = groupsOf(text.slice(gap + 2));
          return [...left, ...Array.from({ length: 8 - left.length - right.length }, () => '0'), ...right];
        })();
  return groups.reduce((value, group) => value * 65536n + BigInt(Number.parseInt(group, 16)), 0n);
}

function isPublicIpv6(address: string): boolean {
  const value = ipv6Value(address);
  const top32 = Number(value >> 96n);
  const low32 = Number(value & 0xffffffffn);
  const mapped = value >> 32n === 0xffffn;
  const nat64 = value >> 32n === 0x64ff9b0000000000000000n;
  if (mapped || nat64) return isPublicIpv4(low32);
  if (Math.floor(top32 / 2 ** 29) !== 1) return false;
  return Math.floor(top32 / 2 ** 16) !== 0x2001 || top32 % 2 ** 16 !== 0x0db8;
}

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPublicIpv4(ipv4Value(address));
  if (version === 6) return isPublicIpv6(address);
  return false;
}

export interface ClientMetadata {
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

export function clientOfMetadataDocument(url: string, document: unknown): ClientMetadata | null {
  const parsed = OauthClientMetadataDocument.safeParse(document);
  if (!parsed.success || parsed.data.client_id !== url) return null;
  if (!parsed.data.redirect_uris.every(isAcceptableRedirectUri)) return null;
  return { clientName: parsed.data.client_name ?? new URL(url).host, redirectUris: parsed.data.redirect_uris };
}

export function metadataCacheSeconds(cacheControl: string | null): number {
  const directives = (cacheControl ?? '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim());
  if (directives.includes('no-store') || directives.includes('no-cache')) return 0;
  const maxAge = directives.map((part) => /^max-age=(\d+)$/.exec(part)?.[1]).find((value) => value !== undefined);
  return maxAge === undefined ? 0 : Math.min(Number(maxAge), OAUTH_METADATA_CACHE_MAX_SECONDS);
}

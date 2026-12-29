import { describe, expect, it } from 'vitest';
import {
  CLIENT_METADATA_MAX_BYTES,
  CLIENT_METADATA_TIMEOUT_MS,
  clientOfMetadataDocument,
  isClientMetadataUrl,
  isPublicAddress,
  metadataCacheSeconds,
} from './oauth-client-metadata.ts';

const URL_ID = 'https://claude.example/oauth/client.json';

describe('[core:oauth-cimd-rules] client metadata documents', () => {
  it('[core:oauth-cimd-rules] the client_id of a document is an https URL with a path, without a fragment or credentials', () => {
    expect(isClientMetadataUrl(URL_ID)).toBe(true);
    expect(isClientMetadataUrl('https://claude.example/')).toBe(false);
    expect(isClientMetadataUrl('https://claude.example')).toBe(false);
    expect(isClientMetadataUrl('http://claude.example/client.json')).toBe(false);
    expect(isClientMetadataUrl('https://claude.example/client.json#x')).toBe(false);
    expect(isClientMetadataUrl('https://u:p@claude.example/client.json')).toBe(false);
    expect(isClientMetadataUrl('https://u@claude.example/client.json')).toBe(false);
    expect(isClientMetadataUrl(`https://claude.example/${'a'.repeat(2000)}`)).toBe(false);
    expect(isClientMetadataUrl('jsc_registered')).toBe(false);
  });

  it('[core:oauth-cimd-rules] a client_id whose host is an IP address is refused, public or not (the connection would skip the lookup that checks the address)', () => {
    for (const clientId of [
      'https://127.0.0.1/x',
      'https://127.0.0.1:9/x',
      'https://10.0.0.1/x',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/x',
      'https://[::1]:9/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://[fe80::1]/x',
      'https://8.8.8.8/client.json',
      'https://[2606:4700::1111]/client.json',
      'https://2130706433/x',
      'https://0x7f.1/x',
    ]) {
      expect({ clientId, accepted: isClientMetadataUrl(clientId) }).toEqual({ clientId, accepted: false });
    }
  });

  it('[core:oauth-cimd-rules] the document must name itself and bring acceptable redirect URIs; without a name, the host names it', () => {
    expect(clientOfMetadataDocument(URL_ID, { client_id: URL_ID, client_name: 'Claude Code', redirect_uris: ['http://localhost/callback'] })).toEqual({
      clientName: 'Claude Code',
      redirectUris: ['http://localhost/callback'],
    });
    expect(clientOfMetadataDocument(URL_ID, { client_id: URL_ID, redirect_uris: ['https://claude.example/cb'] })?.clientName).toBe('claude.example');
    expect(clientOfMetadataDocument(URL_ID, { client_id: 'https://evil.example/client.json', redirect_uris: ['http://localhost/cb'] })).toBeNull();
    expect(clientOfMetadataDocument(URL_ID, { client_id: URL_ID })).toBeNull();
    expect(clientOfMetadataDocument(URL_ID, { client_id: URL_ID, redirect_uris: ['http://evil.example/cb'] })).toBeNull();
    expect(clientOfMetadataDocument(URL_ID, 'not json object')).toBeNull();
  });

  it('[core:oauth-cimd-rules] only a public address is fetched: private, loopback, link-local, shared, reserved and documentation ranges are refused', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '192.0.1.1', '198.20.0.1', '2606:4700::1111', '2606:4700:0:0:0:0:0:1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::808:808']) {
      expect({ address, public: isPublicAddress(address) }).toEqual({ address, public: true });
    }
    for (const address of [
      '0.0.0.0',
      '10.1.2.3',
      '127.0.0.1',
      '100.64.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.10',
      '192.0.0.8',
      '192.0.2.1',
      '198.18.0.1',
      '198.19.0.1',
      '198.51.100.7',
      '203.0.113.9',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fe80::1',
      'fe80:0:0:0:0:0:0:1',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
      '2001:db8::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
      '64:ff9b::a00:1',
      'localhost',
      'not an address',
    ]) {
      expect({ address, public: isPublicAddress(address) }).toEqual({ address, public: false });
    }
  });

  it('[core:oauth-cimd-rules] the document is cached by its Cache-Control, at most 24 hours, and not at all without max-age or with no-store or no-cache', () => {
    expect(metadataCacheSeconds('public, max-age=600')).toBe(600);
    expect(metadataCacheSeconds('max-age=999999')).toBe(86400);
    expect(metadataCacheSeconds('no-store, max-age=600')).toBe(0);
    expect(metadataCacheSeconds('No-Cache')).toBe(0);
    expect(metadataCacheSeconds('public')).toBe(0);
    expect(metadataCacheSeconds(null)).toBe(0);
  });

  it('[core:oauth-cimd-rules] the fetch waits at most 5 seconds and reads at most 5 KiB', () => {
    expect(CLIENT_METADATA_TIMEOUT_MS).toBe(5000);
    expect(CLIENT_METADATA_MAX_BYTES).toBe(5120);
  });
});

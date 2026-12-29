import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { S3_SERVER_IMAGE } from './s3-server.ts';

function readFromRepo(path: string): string {
  return readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
}

function serviceImage(composePath: string, service: string): string | undefined {
  const block = new RegExp(`^  ${service}:\\n((?:    .*\\n|\\n)+)`, 'm').exec(readFromRepo(composePath));
  return new RegExp('^ {4}image: "?([^"\\n]+?)"?\\s*$', 'm').exec(block?.[1] ?? '')?.[1];
}

const COMPOSES = ['infra/compose.yml', 'infra/prod/compose.yml'] as const;

describe('S3 server image', () => {
  it('[testing:s3-image-same-in-composes] S3_SERVER_IMAGE is the image of seaweedfs and seaweedfs-init in both composes', () => {
    expect(S3_SERVER_IMAGE).toMatch(/^chrislusf\/seaweedfs:\d+\.\d+$/);
    for (const compose of COMPOSES) {
      for (const service of ['seaweedfs', 'seaweedfs-init']) {
        expect(serviceImage(compose, service), `${compose}: ${service}`).toBe(S3_SERVER_IMAGE);
      }
    }
  });
});

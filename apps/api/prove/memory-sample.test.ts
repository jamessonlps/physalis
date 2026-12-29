import { spawn } from 'node:child_process';
import { totalmem } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemorySample } from './api-process.ts';
import { readMemorySample } from './memory-sample.ts';

const MB = 1024 * 1024;

describe('readMemorySample', () => {
  it('[prove:portable-rss-peak] the peak is maxRSS in KiB times 1024, and not the current RSS', () => {
    const sample = readMemorySample({
      memoryUsage: () => ({ rss: 100 * MB, heapUsed: 20 * MB, heapTotal: 30 * MB }),
      resourceUsage: () => ({ maxRSS: 163840 }),
    });
    expect(sample.peakRss).toBe(163840 * 1024);
    expect(sample.peakRss).not.toBe(sample.rss);
    expect(sample).toEqual({ rss: 100 * MB, heapUsed: 20 * MB, heapTotal: 30 * MB, peakRss: 163840 * 1024 });
  });

  it('[prove:portable-rss-peak] in the real process the peak is above 1 MB, fits in RAM and is not below the RSS read before', () => {
    const sample = readMemorySample();
    expect(sample.peakRss).toBeGreaterThan(MB);
    expect(sample.peakRss).toBeLessThanOrEqual(totalmem());
    expect(sample.peakRss).toBeGreaterThanOrEqual(sample.rss);
  });

  it('[prove:portable-rss-peak] the child process with the heap-probe answers the memory request with a sample that api-process accepts', async () => {
    const child = spawn(
      process.execPath,
      ['--expose-gc', '--import', resolve(import.meta.dirname, 'heap-probe.ts'), '-e', 'setInterval(() => {}, 1000)'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );
    try {
      const reply = await new Promise<unknown>((done, fail) => {
        const timer = setTimeout(() => {
          fail(new Error('the heap-probe did not answer in 20 s'));
        }, 20_000);
        child.once('error', fail);
        child.on('message', (message) => {
          clearTimeout(timer);
          done(message);
        });
        const ask = setInterval(() => {
          if (child.connected) child.send({ type: 'memory' });
          else clearInterval(ask);
        }, 200);
        child.once('exit', () => {
          clearInterval(ask);
        });
        child.on('message', () => {
          clearInterval(ask);
        });
      });
      const sample = MemorySample.parse(reply);
      expect(sample.peakRss).toBeGreaterThan(MB);
    } finally {
      child.kill('SIGKILL');
    }
  });
});

import { defineConfig } from '@playwright/test';

const referencesDir = process.env['VISUAL_REFERENCES_DIR'] ?? '{testDir}/references';

export default defineConfig({
  testDir: '.',
  testMatch: 'stories.spec.ts',
  snapshotPathTemplate: `${referencesDir}/{arg}{ext}`,
  outputDir: '../test-results',
  updateSnapshots: 'none',
  fullyParallel: true,
  workers: Number(process.env['VISUAL_WORKERS'] ?? 2),
  forbidOnly: true,
  retries: 0,
  reporter: [['line']],
  expect: {
    timeout: Number(process.env['VISUAL_TIMEOUT'] ?? 15_000),
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      threshold: 0.15,
      maxDiffPixelRatio: 0.0001,
    },
  },
  use: {
    browserName: 'chromium',
    locale: 'en-US',
    timezoneId: 'America/Sao_Paulo',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  },
});

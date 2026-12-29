import { EXTRACT_MAX_BYTES, extractFile } from '@physalis/core/testing';
import { describe, expect, it } from 'vitest';
import { asciiText, DESCRIPTION_BANDS, FILE_SIZES, parseVolumeArgs, planVolume, VOLUME_TERMS, DEFAULT_VOLUME, volumeDescription, volumeDocx, volumePdf } from './seed-volume.ts';

describe('[bench:volume-distribution] the volume database plan', () => {
  const plan = planVolume();

  it('[bench:volume-distribution] the default plan has exactly 20,000 tasks, 200 lists and 100,000 activities', () => {
    expect(plan.lists).toHaveLength(DEFAULT_VOLUME.lists);
    expect(plan.tasks).toHaveLength(DEFAULT_VOLUME.tasks);
    expect(plan.tasks.reduce((sum, task) => sum + task.activities, 0)).toBe(DEFAULT_VOLUME.activities);
    expect(plan.tasks.every((task) => task.activities === 5)).toBe(true);
    expect(new Set(plan.tasks.map((task) => task.title)).size).toBe(DEFAULT_VOLUME.tasks);
    expect(new Set(plan.lists.map((list) => list.name)).size).toBe(DEFAULT_VOLUME.lists);
    const perList = new Map<number, number>();
    for (const task of plan.tasks) perList.set(task.listIndex, (perList.get(task.listIndex) ?? 0) + 1);
    expect([...perList.values()].every((count) => count === 100)).toBe(true);
  });

  it('[bench:volume-distribution] descriptions from 2 to 50,000 characters, 90% up to 500, 8% up to 10,000 and 2% up to 50,000', () => {
    const lengths = plan.tasks.map((task) => task.descriptionLength);
    expect(Math.min(...lengths)).toBe(2);
    expect(Math.max(...lengths)).toBe(50_000);
    const [first, second, third] = DESCRIPTION_BANDS;
    expect(lengths.filter((length) => length >= first.min && length <= first.max)).toHaveLength(18_000);
    expect(lengths.filter((length) => length >= second.min && length <= second.max)).toHaveLength(1_600);
    expect(lengths.filter((length) => length >= third.min && length <= third.max)).toHaveLength(400);
  });

  it('[bench:volume-distribution] the description text has the planned size and, above 500, ends with the long-description term', () => {
    const sample = [plan.tasks[0], plan.tasks[1], ...plan.tasks.slice(2, 400)];
    for (const task of sample) {
      if (task === undefined) throw new Error('plan without a task');
      const text = volumeDescription(plan, task);
      expect(text).toHaveLength(task.descriptionLength);
      expect(text.endsWith(` ${VOLUME_TERMS.long}`)).toBe(task.descriptionLength > 500);
    }
    expect(plan.tasks.filter((task) => task.title.includes(VOLUME_TERMS.rare))).toHaveLength(20);
  });

  it('[bench:volume-distribution] the same seed gives the same plan and another seed gives a different one', () => {
    const small = { tasks: 300, lists: 7, activities: 1000 };
    expect(planVolume({ ...small, seed: 42 })).toEqual(planVolume({ ...small, seed: 42 }));
    expect(planVolume({ ...small, seed: 43 }).tasks.map((task) => task.descriptionLength)).not.toEqual(planVolume({ ...small, seed: 42 }).tasks.map((task) => task.descriptionLength));
    const one = planVolume({ ...small, seed: 42 });
    const task = one.tasks[5];
    if (task === undefined) throw new Error('plan without a task');
    expect(volumeDescription(one, task)).toBe(volumeDescription(planVolume({ ...small, seed: 42 }), task));
  });

  it('[bench:volume-distribution] at a small scale the counts stay exact, with the leftover activities on the first tasks', () => {
    const small = planVolume({ tasks: 50, lists: 4, activities: 123, seed: 1 });
    expect(small.tasks).toHaveLength(50);
    expect(small.lists).toHaveLength(4);
    expect(small.tasks.reduce((sum, task) => sum + task.activities, 0)).toBe(123);
    expect(small.tasks.map((task) => task.activities).slice(0, 23).every((count) => count === 3)).toBe(true);
    expect(small.tasks.map((task) => task.activities).slice(23).every((count) => count === 2)).toBe(true);
    const tiny = planVolume({ tasks: 10, lists: 1, activities: 10, seed: 1 });
    expect(tiny.tasks).toHaveLength(10);
    expect(tiny.tasks[0]?.descriptionLength).toBe(2);
    expect(tiny.tasks.every((task) => task.descriptionLength <= 10_000)).toBe(true);
  });

  it('[bench:volume-distribution] refuses a plan with no list, with fewer than two tasks or with fewer activities than tasks', () => {
    expect(() => planVolume({ lists: 0 })).toThrow('list');
    expect(() => planVolume({ tasks: 1 })).toThrow('two tasks');
    expect(() => planVolume({ tasks: 10, activities: 9 })).toThrow('activity per task');
  });
});

describe('[bench:volume-distribution] the command line of the volume seed', () => {
  it('reads the workspace and the English options into the plan options and the files folder', () => {
    expect(parseVolumeArgs(['--workspace', 'w1', '--tasks', '60', '--lists', '5', '--activities', '250', '--seed', '7', '--files-dir', 'out'])).toEqual({
      workspaceId: 'w1',
      options: { tasks: 60, lists: 5, activities: 250, seed: 7 },
      filesDir: 'out',
    });
  });

  it('with only the workspace, leaves every option out so the plan uses its defaults', () => {
    expect(parseVolumeArgs(['--workspace', 'w1'])).toEqual({ workspaceId: 'w1', options: {} });
  });

  it('refuses a missing or empty workspace', () => {
    expect(() => parseVolumeArgs(['--tasks', '60'])).toThrow('missing --workspace <id>');
    expect(() => parseVolumeArgs(['--workspace', ''])).toThrow('missing --workspace <id>');
  });

  it('refuses an unknown flag before anything is written', () => {
    expect(() => parseVolumeArgs(['--workspace', 'w1', '--unknown', '5'])).toThrow("Unknown option '--unknown'");
  });
});

describe('[bench:volume-distribution] phase B test files', () => {
  const extract = (bytes: Uint8Array, mimeType: string, name: string) =>
    extractFile({ mimeType, name, sizeBytes: bytes.length, open: () => Promise.resolve(new Blob([Buffer.from(bytes)]).stream()) });

  it('[bench:volume-distribution] the PDFs and DOCXs go from 2 to 10 MiB and the largest sits at the extraction ceiling, never above, and is extracted', async () => {
    expect(FILE_SIZES).toHaveLength(8);
    expect(FILE_SIZES[0]).toBe(2 * 1024 * 1024);
    const larger = Math.max(...FILE_SIZES);
    expect(larger).toBe(EXTRACT_MAX_BYTES);
    const pdf = volumePdf(larger, 7000);
    const docx = volumeDocx(larger, 7500);
    expect(pdf.length).toBe(larger);
    expect(docx.length).toBe(larger);
    expect(volumePdf(FILE_SIZES[0] ?? 0, 0).length).toBe(FILE_SIZES[0]);
    const extractedFromPdf = await extract(pdf, 'application/pdf', 'measurement-08.pdf');
    expect(extractedFromPdf.outcome).toBe('text');
    const extractedFromDocx = await extract(docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'measurement-08.docx');
    expect(extractedFromDocx.outcome).toBe('text');
  }, 60_000);
});

describe('[testing:seed-ascii-text-at-size] ASCII padding text for the files', () => {
  it('[testing:seed-ascii-text-at-size] returns exactly the requested size, from 0 to 300 and at the file sizes, with any seed', () => {
    for (const seed of [0, 7, 1234]) {
      for (let size = 0; size <= 300; size += 1) expect(asciiText(size, seed)).toHaveLength(size);
      expect(asciiText(80, seed)).toHaveLength(80);
    }
    expect(asciiText(1_048_576, 7)).toHaveLength(1_048_576);
  });

  it('[testing:seed-ascii-text-at-size] the case that used to fail: with seed 7 the first word plus the space add up to exactly 10, and the 10-character text does not come out with 9', () => {
    const text = asciiText(10, 7);
    expect(text).toHaveLength(10);
    expect(text.startsWith('budget ')).toBe(true);
  });

  it('[testing:seed-ascii-text-at-size] is deterministic, changes with the seed and has only printable ASCII', () => {
    expect(asciiText(500, 42)).toBe(asciiText(500, 42));
    expect(asciiText(500, 42)).not.toBe(asciiText(500, 43));
    expect(asciiText(1000, 3)).toMatch(/^[a-z ]+$/);
    expect(asciiText(0, 3)).toBe('');
  });
});

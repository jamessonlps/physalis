import { createConnection, readDatabaseUrl } from '@physalis/db';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asciiText, FILE_SIZES, parseVolumeArgs, seedVolume, TEXT_SIZE, volumeDocx, volumePdf } from './seed-volume.ts';

async function writeFiles(folder: string): Promise<{ name: string; bytes: number }[]> {
  await mkdir(folder, { recursive: true });
  const written: { name: string; bytes: number }[] = [];
  for (const [index, size] of FILE_SIZES.entries()) {
    const pdf = volumePdf(size, index * 1000);
    const docx = volumeDocx(size, index * 1000 + 500);
    written.push({ name: `measurement-${String(index + 1).padStart(2, '0')}.pdf`, bytes: pdf.length }, { name: `measurement-${String(index + 1).padStart(2, '0')}.docx`, bytes: docx.length });
    await writeFile(join(folder, `measurement-${String(index + 1).padStart(2, '0')}.pdf`), pdf);
    await writeFile(join(folder, `measurement-${String(index + 1).padStart(2, '0')}.docx`), docx);
  }
  for (let index = 0; index < 4; index += 1) {
    const name = `measurement-${String(index + 1).padStart(2, '0')}.txt`;
    const content = asciiText(TEXT_SIZE, index * 77);
    written.push({ name, bytes: Buffer.byteLength(content) });
    await writeFile(join(folder, name), content);
  }
  return written;
}

const { workspaceId, options, filesDir } = parseVolumeArgs(process.argv.slice(2));

const connection = createConnection(readDatabaseUrl(process.env));
try {
  const started = performance.now();
  const result = await seedVolume(connection, { workspaceId, ...options });
  const files = filesDir === undefined ? [] : await writeFiles(filesDir);
  console.log(JSON.stringify({ ...result, seconds: Math.round((performance.now() - started) / 100) / 10, files }));
} finally {
  await connection.close();
}

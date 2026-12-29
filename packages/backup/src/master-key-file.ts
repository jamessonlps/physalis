import { randomBytes } from 'node:crypto';
import { open, readFile, stat } from 'node:fs/promises';
import { errnoCode, MasterKeyError, MasterKeyExistsError } from './errors.ts';
import { MASTER_KEY_BYTES, MasterKey } from './keys.ts';

export const MASTER_KEY_FILE_MODE = 0o600;

const MAX_FILE_BYTES = 128;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function octal(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`;
}

export async function generateMasterKey(path: string): Promise<MasterKey> {
  const bytes = randomBytes(MASTER_KEY_BYTES);
  let handle;
  try {
    handle = await open(path, 'wx', MASTER_KEY_FILE_MODE);
  } catch (error) {
    if (errnoCode(error) === 'EEXIST') throw new MasterKeyExistsError();
    throw error;
  }
  try {
    await handle.writeFile(`${bytes.toString('base64')}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return MasterKey.fromBytes(bytes);
}

export async function readMasterKey(path: string): Promise<MasterKey> {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new MasterKeyError('missing', 'the file does not exist or cannot be opened');
  }
  if (!info.isFile()) throw new MasterKeyError('not_a_file', 'the path is not a regular file');
  if ((info.mode & 0o077) !== 0) {
    throw new MasterKeyError('permissions', `the permission must be ${octal(MASTER_KEY_FILE_MODE)}, with no access for group or others (it is ${octal(info.mode)})`);
  }
  if (info.size > MAX_FILE_BYTES) throw new MasterKeyError('size', `the file must contain ${String(MASTER_KEY_BYTES)} bytes in base64`);
  const text = (await readFile(path, 'utf8')).trim();
  if (!BASE64.test(text) || text.length % 4 !== 0) throw new MasterKeyError('encoding', 'the content is not valid base64');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length !== MASTER_KEY_BYTES) throw new MasterKeyError('size', `the file must contain ${String(MASTER_KEY_BYTES)} bytes in base64`);
  return MasterKey.fromBytes(bytes);
}

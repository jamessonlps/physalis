import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SESSION_TOKEN_PATTERN,
} from '@physalis/contracts';
import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { parseOrFail } from '../../../shared/domain/index.ts';

const SCRYPT_OPTIONS = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 } as const;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const derive = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);

const StoredHash = z.tuple([
  z.literal('scrypt'),
  z.literal('v1'),
  z.base64url().length(22),
  z.base64url().length(86),
]);

export const DUMMY_PASSWORD_HASH =
  'scrypt$v1$ORNhbpteZIawLhiX4_S9Kw$CsuwXlnkEhIjxrVgA7FRGCdvuCl_dBmlQ6ULB7PPvbcxwCZbkvFM01QpGuXYVmK4oUR-m_V7FwJ7bY7l1I7gNQ';

function decode(parts: z.output<typeof StoredHash>): { salt: Buffer; key: Buffer } {
  return { salt: Buffer.from(parts[2], 'base64url'), key: Buffer.from(parts[3], 'base64url') };
}

const DUMMY = decode(StoredHash.parse(DUMMY_PASSWORD_HASH.split('$')));

function keyOf(password: string, salt: Buffer): Promise<Buffer> {
  return derive(password.normalize('NFKC'), salt, KEY_BYTES, SCRYPT_OPTIONS);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await keyOf(password, salt);
  return `scrypt$v1$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parsed = stored === null ? undefined : StoredHash.safeParse(stored.split('$'));
  const usable = parsed?.success === true;
  const { salt, key } = usable ? decode(parsed.data) : DUMMY;
  const actual = await keyOf(password, salt);
  return timingSafeEqual(actual, key) && usable;
}

export function parseNewPassword(value: unknown): string {
  return parseOrFail(z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH), value, ['password']);
}

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function isSessionToken(value: string): boolean {
  return SESSION_TOKEN_PATTERN.test(value);
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function sessionExpiry(now: Date): Date {
  return new Date(now.getTime() + SESSION_TTL_MS);
}

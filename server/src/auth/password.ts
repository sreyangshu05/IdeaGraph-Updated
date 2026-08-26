/**
 * Password hashing using Node's built-in crypto.scrypt.
 *
 * Dependency-free and cryptographically sound: each password is salted
 * with a random 16-byte salt and hashed with scrypt(N=2^15, r=8, p=1).
 * The salt is stored alongside the hash so verification is deterministic.
 */

import { randomBytes, scrypt as _scrypt, timingSafeEqual } from 'crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384; // 2^14
const SCRYPT_BLOCK = 8;
const SCRYPT_PARALLEL = 1;
const SALT_BYTES = 16;

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    _scrypt(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_COST, r: SCRYPT_BLOCK, p: SCRYPT_PARALLEL }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await scryptAsync(password, salt);
  return { hash: hash.toString('base64'), salt: salt.toString('base64') };
}

export async function verifyPassword(
  password: string,
  storedHash: string,
  storedSalt: string,
): Promise<boolean> {
  try {
    const salt = Buffer.from(storedSalt, 'base64');
    const expected = Buffer.from(storedHash, 'base64');
    const actual = await scryptAsync(password, salt);
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export const PASSWORD_MIN_LENGTH = 8;

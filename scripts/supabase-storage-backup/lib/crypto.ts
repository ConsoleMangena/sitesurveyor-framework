// Client-side encryption for backup payloads: AES-256-GCM with a key derived
// from a passphrase via scrypt. Zero dependencies (node:crypto only).
//
// Payload format (binary, concatenated):
//
//   magic  "SSB1"   4 bytes   format marker / version
//   salt             16 bytes  scrypt salt (random per payload)
//   nonce            12 bytes  GCM nonce (random per payload)
//   tag              16 bytes  GCM authentication tag
//   ciphertext       N bytes
//
// The header (magic|salt|nonce) is authenticated as GCM AAD, so a tampered
// salt or nonce fails decryption instead of silently deriving a wrong key.
// The manifest records the SHA-256 of the PLAINTEXT; the GCM tag guarantees
// ciphertext integrity, and restore re-verifies the plaintext hash after
// decryption before anything is uploaded back to Supabase.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";

const MAGIC = Buffer.from("SSB1", "ascii");
const SALT_LENGTH = 16;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32; // AES-256
const HEADER_LENGTH = MAGIC.length + SALT_LENGTH + NONCE_LENGTH;

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  // scrypt defaults (N=16384, r=8, p=1) need ~16 MiB, within node's default
  // maxmem. Derived per payload because the salt is random per payload.
  return scryptSync(passphrase, salt, KEY_LENGTH);
}

export function encryptBuffer(plain: Buffer, passphrase: string): Buffer {
  const salt = randomBytes(SALT_LENGTH);
  const nonce = randomBytes(NONCE_LENGTH);
  const header = Buffer.concat([MAGIC, salt, nonce]);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(passphrase, salt), nonce);
  cipher.setAAD(header);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, cipher.getAuthTag(), ciphertext]);
}

export function decryptBuffer(data: Buffer, passphrase: string): Buffer {
  if (data.length < HEADER_LENGTH + TAG_LENGTH) {
    throw new Error("encrypted payload is too short to be valid");
  }
  const header = data.subarray(0, HEADER_LENGTH);
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("not an SSB1 encrypted payload (bad magic bytes)");
  }
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH);
  const nonce = header.subarray(MAGIC.length + SALT_LENGTH, HEADER_LENGTH);
  const tag = data.subarray(HEADER_LENGTH, HEADER_LENGTH + TAG_LENGTH);
  const ciphertext = data.subarray(HEADER_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(passphrase, salt), nonce);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  // final() throws when the GCM tag does not verify: wrong passphrase or
  // tampered ciphertext both land here.
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function isEncryptedPayload(data: Buffer): boolean {
  return data.length >= MAGIC.length && data.subarray(0, MAGIC.length).equals(MAGIC);
}

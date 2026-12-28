import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decryptBuffer,
  encryptBuffer,
  isEncryptedPayload,
  sha256Hex,
} from "../lib/crypto.ts";

test("sha256Hex matches the well-known vector for 'abc'", () => {
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("encrypt/decrypt round-trips arbitrary bytes", () => {
  const plain = Buffer.from("hello storage backup \u0000\u00ff binary", "utf8");
  const encrypted = encryptBuffer(plain, "correct horse battery staple");
  assert.ok(isEncryptedPayload(encrypted));
  assert.notDeepEqual(encrypted, plain);
  assert.deepEqual(decryptBuffer(encrypted, "correct horse battery staple"), plain);
});

test("empty payload round-trips", () => {
  const encrypted = encryptBuffer(Buffer.alloc(0), "pw");
  assert.deepEqual(decryptBuffer(encrypted, "pw"), Buffer.alloc(0));
});

test("two encryptions of the same plaintext differ (random salt+nonce)", () => {
  const plain = Buffer.from("same input");
  const a = encryptBuffer(plain, "pw");
  const b = encryptBuffer(plain, "pw");
  assert.notDeepEqual(a, b);
  assert.deepEqual(decryptBuffer(a, "pw"), plain);
  assert.deepEqual(decryptBuffer(b, "pw"), plain);
});

test("wrong passphrase fails authentication", () => {
  const encrypted = encryptBuffer(Buffer.from("secret"), "right");
  assert.throws(() => decryptBuffer(encrypted, "wrong"));
});

test("tampered ciphertext fails authentication", () => {
  const encrypted = encryptBuffer(Buffer.from("secret"), "pw");
  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 0xff;
  assert.throws(() => decryptBuffer(tampered, "pw"));
});

test("tampered header (salt) fails authentication via AAD", () => {
  const encrypted = encryptBuffer(Buffer.from("secret"), "pw");
  const tampered = Buffer.from(encrypted);
  tampered[5] ^= 0xff; // inside the salt, which is authenticated as AAD
  assert.throws(() => decryptBuffer(tampered, "pw"));
});

test("non-SSB1 data is rejected with a clear error", () => {
  // Long enough to pass the length check, so the magic check is what fires.
  const notEncrypted = Buffer.from(
    "this is not an encrypted payload but it is definitely long enough to pass",
  );
  assert.throws(() => decryptBuffer(notEncrypted, "pw"), {
    message: /bad magic/,
  });
});

test("truncated payload is rejected", () => {
  assert.throws(() => decryptBuffer(Buffer.from("SSB1"), "pw"), { message: /too short/ });
});

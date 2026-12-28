import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildManifest,
  parseManifest,
  serializeManifest,
  sha256Hex,
} from "../lib/manifest.ts";

function sampleManifest() {
  return buildManifest({
    backupId: "20251228T015900Z",
    createdAt: "2025-12-28T01:59:00.000Z",
    supabaseUrl: "https://project.supabase.co",
    encrypted: false,
    buckets: [
      {
        id: "portfolio-media",
        public: true,
        objects: [
          {
            key: "photos/team photo.jpg",
            size: 123,
            sha256: sha256Hex("abc"),
            contentType: "image/jpeg",
            lastModified: "2025-01-01T00:00:00.000Z",
          },
        ],
      },
    ],
  });
}

test("manifest serializes and parses back to an equal structure", () => {
  const manifest = sampleManifest();
  const parsed = parseManifest(serializeManifest(manifest));
  assert.deepEqual(parsed, manifest);
});

test("parse rejects invalid JSON", () => {
  assert.throws(() => parseManifest("{not json"), { message: /not valid JSON/ });
});

test("parse rejects an unsupported version", () => {
  const manifest = sampleManifest() as unknown as Record<string, unknown>;
  manifest.version = 2;
  assert.throws(() => parseManifest(JSON.stringify(manifest)), {
    message: /unsupported manifest version/,
  });
});

test("parse rejects a missing backupId", () => {
  const manifest = sampleManifest() as unknown as Record<string, unknown>;
  delete manifest.backupId;
  assert.throws(() => parseManifest(JSON.stringify(manifest)), { message: /backupId/ });
});

test("parse rejects a malformed sha256", () => {
  const manifest = sampleManifest();
  manifest.buckets[0].objects[0].sha256 = "not-a-hash";
  assert.throws(() => parseManifest(serializeManifest(manifest)), {
    message: /invalid sha256/,
  });
});

test("parse rejects a negative size", () => {
  const manifest = sampleManifest();
  manifest.buckets[0].objects[0].size = -1;
  assert.throws(() => parseManifest(serializeManifest(manifest)), { message: /invalid size/ });
});

test("parse rejects a missing public flag", () => {
  const manifest = sampleManifest() as unknown as {
    buckets: { id: string; objects: unknown[] }[];
  };
  delete (manifest.buckets[0] as unknown as Record<string, unknown>).public;
  assert.throws(() => parseManifest(JSON.stringify(manifest)), { message: /public flag/ });
});

test("parse rejects an unknown encryption algorithm", () => {
  const manifest = sampleManifest() as unknown as {
    encryption: { algorithm: string };
  };
  manifest.encryption.algorithm = "rot13";
  assert.throws(() => parseManifest(JSON.stringify(manifest)), {
    message: /unknown encryption algorithm/,
  });
});

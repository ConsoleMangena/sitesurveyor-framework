// Backup manifest: the inventory of record for one backup run.
//
// The manifest lists every object with its key, size and plaintext SHA-256,
// plus the source bucket's public flag (so a restore can recreate missing
// buckets with the same visibility) and whether the payload is encrypted.
// Restore verifies every downloaded object against these hashes before
// uploading anything back to Supabase.

import { sha256Hex } from "./crypto.ts";

export interface ManifestObject {
  key: string;
  size: number;
  sha256: string;
  contentType?: string;
  lastModified?: string;
}

export interface ManifestBucket {
  id: string;
  public: boolean;
  objects: ManifestObject[];
}

export interface Manifest {
  version: 1;
  backupId: string;
  createdAt: string;
  source: { supabaseUrl: string };
  encryption: { algorithm: "aes-256-gcm" | "none" };
  buckets: ManifestBucket[];
}

export function buildManifest(input: {
  backupId: string;
  createdAt: string;
  supabaseUrl: string;
  encrypted: boolean;
  buckets: ManifestBucket[];
}): Manifest {
  return {
    version: 1,
    backupId: input.backupId,
    createdAt: input.createdAt,
    source: { supabaseUrl: input.supabaseUrl },
    encryption: { algorithm: input.encrypted ? "aes-256-gcm" : "none" },
    buckets: input.buckets,
  };
}

export function serializeManifest(manifest: Manifest): string {
  return JSON.stringify(manifest, null, 2);
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Parse and validate a manifest. Throws with a specific message on bad input. */
export function parseManifest(text: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("manifest is not valid JSON");
  }
  const m = raw as Partial<Manifest>;
  if (m.version !== 1) throw new Error(`unsupported manifest version: ${String(m.version)}`);
  if (typeof m.backupId !== "string" || m.backupId.length === 0) {
    throw new Error("manifest is missing backupId");
  }
  if (typeof m.createdAt !== "string") throw new Error("manifest is missing createdAt");
  if (!m.source || typeof m.source.supabaseUrl !== "string") {
    throw new Error("manifest is missing source.supabaseUrl");
  }
  if (!m.encryption || (m.encryption.algorithm !== "aes-256-gcm" && m.encryption.algorithm !== "none")) {
    throw new Error("manifest has an unknown encryption algorithm");
  }
  if (!Array.isArray(m.buckets)) throw new Error("manifest is missing buckets[]");
  for (const bucket of m.buckets) {
    if (typeof bucket.id !== "string" || bucket.id.length === 0) {
      throw new Error("manifest bucket is missing an id");
    }
    if (typeof bucket.public !== "boolean") {
      throw new Error(`manifest bucket ${bucket.id} is missing the public flag`);
    }
    if (!Array.isArray(bucket.objects)) {
      throw new Error(`manifest bucket ${bucket.id} is missing objects[]`);
    }
    for (const obj of bucket.objects) {
      if (typeof obj.key !== "string" || obj.key.length === 0) {
        throw new Error(`manifest bucket ${bucket.id} has an object with no key`);
      }
      if (typeof obj.size !== "number" || obj.size < 0) {
        throw new Error(`manifest object ${bucket.id}/${obj.key} has an invalid size`);
      }
      if (typeof obj.sha256 !== "string" || !SHA256_HEX.test(obj.sha256)) {
        throw new Error(`manifest object ${bucket.id}/${obj.key} has an invalid sha256`);
      }
    }
  }
  return m as Manifest;
}

export { sha256Hex };

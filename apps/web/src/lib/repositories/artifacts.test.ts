/**
 * The client half of the archive: reading the index, and pushing a file in.
 *
 * The push exists for the desktop case — a sidecar has no service role, so its
 * engine cannot upload anything, and the files that make a laptop worth using
 * would never leave it. What is tested here is the part the security depends
 * on: the object path carries the workspace id first, and the bytes go up
 * before the row that claims they exist.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { ARTIFACT_BUCKET, artifactPath, listArchivedArtifacts, pushArtifact } from "./artifacts.ts";
import { supabase } from "../supabase/client.ts";

vi.mock("../supabase/client.ts", () => ({
  supabase: { from: vi.fn(), storage: { from: vi.fn() } },
}));
vi.mock("../auth/session.ts", () => ({
  getCurrentSession: vi.fn(async () => ({ user: { id: "member-id" } })),
}));

const workspaceId = "11111111-1111-4111-8111-111111111111";
const bucket = { upload: vi.fn() };
const fromMock = vi.mocked(supabase.from);

function selection(result: unknown, error: { message: string } | null = null) {
  const chain = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    upsert: vi.fn(),
    single: vi.fn(async () => ({ data: result, error })),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: result, error }),
  };
  for (const method of ["select", "eq", "order", "limit", "upsert"] as const) {
    chain[method].mockReturnValue(chain);
  }
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(supabase.storage.from).mockReturnValue(bucket as never);
  bucket.upload.mockResolvedValue({ data: {}, error: null });
});

describe("artifactPath", () => {
  it("starts with the workspace, because the bucket policy reads that segment", () => {
    const path = artifactPath({
      workspaceId,
      kind: "output",
      siteSlug: "19.50S_29.85E",
      cacheKey: "fd44f8a75938275cbdb8",
      name: "dossier.json",
    });

    expect(path).toBe(`${workspaceId}/output/19.50S_29.85E/fd44f8a75938275cbdb8/dossier.json`);
    expect(path.split("/")[0]).toBe(workspaceId);
  });

  it("never lets a name escape its folder", () => {
    const path = artifactPath({
      workspaceId,
      kind: "raw",
      siteSlug: "s",
      cacheKey: "k",
      name: "/dem.tif",
    });

    expect(path).toBe(`${workspaceId}/raw/s/k/dem.tif`);
  });
});

describe("pushArtifact", () => {
  const input = {
    workspaceId,
    blob: new Blob([new Uint8Array(2048)], { type: "image/tiff" }),
    name: "dem.tif",
    kind: "raw" as const,
    siteSlug: "19.50S_29.85E",
    cacheKey: "fd44f8a75938275cbdb8",
    coverage: "dem_cog_30m",
  };

  it("uploads the bytes and only then records the row", async () => {
    const chain = selection({
      id: "row-1",
      path: `${workspaceId}/raw/19.50S_29.85E/fd44f8a75938275cbdb8/dem.tif`,
      kind: "raw",
      site_slug: "19.50S_29.85E",
      cache_key: "fd44f8a75938275cbdb8",
      bytes: 2048,
      content_type: "image/tiff",
      coverage: "dem_cog_30m",
      created_at: "2027-01-07T00:00:00Z",
    });
    fromMock.mockReturnValue(chain as never);

    const stored = await pushArtifact(input);

    expect(supabase.storage.from).toHaveBeenCalledWith(ARTIFACT_BUCKET);
    expect(bucket.upload).toHaveBeenCalledWith(
      `${workspaceId}/raw/19.50S_29.85E/fd44f8a75938275cbdb8/dem.tif`,
      input.blob,
      expect.objectContaining({ upsert: true }),
    );
    // Bytes first: a row without an object is a dead entry.
    expect(bucket.upload.mock.invocationCallOrder[0]).toBeLessThan(
      chain.upsert.mock.invocationCallOrder[0],
    );
    expect(stored.name).toBe("dem.tif");
    expect(stored.coverage).toBe("dem_cog_30m");
  });

  it("does not record a row when the upload failed", async () => {
    bucket.upload.mockResolvedValue({ data: null, error: { message: "new row violates policy" } });
    const chain = selection(null);
    fromMock.mockReturnValue(chain as never);

    await expect(pushArtifact(input)).rejects.toMatchObject({ message: "new row violates policy" });
    expect(chain.upsert).not.toHaveBeenCalled();
  });
});

describe("listArchivedArtifacts", () => {
  it("asks for one workspace, newest first", async () => {
    const chain = selection([
      {
        id: "row-1",
        path: `${workspaceId}/raw/site/key/dem.tif`,
        kind: "raw",
        site_slug: "site",
        cache_key: "key",
        bytes: 2048,
        content_type: "image/tiff",
        coverage: null,
        created_at: "2027-01-07T00:00:00Z",
      },
    ]);
    fromMock.mockReturnValue(chain as never);

    const items = await listArchivedArtifacts(workspaceId, { kind: "raw", siteSlug: "site" });

    expect(fromMock).toHaveBeenCalledWith("workspace_artifacts");
    expect(chain.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
    expect(chain.eq).toHaveBeenCalledWith("kind", "raw");
    expect(chain.eq).toHaveBeenCalledWith("site_slug", "site");
    expect(chain.order).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(items[0].name).toBe("dem.tif");
  });
});

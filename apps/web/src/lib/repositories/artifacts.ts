/**
 * The workspace's Storage archive, as a signed-in user sees it.
 *
 * The table is the index, the bucket is the bytes, and both are scoped by the
 * caller's membership through row-level security — the client cannot widen that
 * by asking differently, which is why this reads the table directly instead of
 * going through the engine. A desktop sidecar has no service role, so an engine
 * round trip could never answer for a file pushed from a laptop.
 *
 * Restoring a file into the engine's folders still goes through the engine: the
 * place a file has to appear is on the engine's disk, and only the engine knows
 * where that is.
 */

import { getCurrentSession } from "../auth/session.ts";
import { supabase } from "../supabase/client.ts";

/** The bucket the engine archives into (`apps/engine/src/artifacts.py`). */
export const ARTIFACT_BUCKET = "workspace-artifacts";

export type ArtifactKind = "raw" | "output" | "deliverable";

export interface ArchivedArtifact {
  id: string;
  path: string;
  /** Last path segment: what the panel shows and the console refers to. */
  name: string;
  kind: ArtifactKind;
  site_slug: string | null;
  cache_key: string | null;
  bytes: number;
  content_type: string | null;
  coverage: string | null;
  created_at: string;
}

interface ArtifactRow {
  id: string;
  path: string;
  kind: ArtifactKind;
  site_slug: string | null;
  cache_key: string | null;
  bytes: number | null;
  content_type: string | null;
  coverage: string | null;
  created_at: string;
}

function toArtifact(row: ArtifactRow): ArchivedArtifact {
  return {
    id: row.id,
    path: row.path,
    name: row.path.split("/").pop() ?? row.path,
    kind: row.kind,
    site_slug: row.site_slug,
    cache_key: row.cache_key,
    bytes: row.bytes ?? 0,
    content_type: row.content_type,
    coverage: row.coverage,
    created_at: row.created_at,
  };
}

export interface ListArtifactsOptions {
  kind?: ArtifactKind;
  /** Only this AOI's files, newest first. */
  siteSlug?: string;
  limit?: number;
}

export async function listArchivedArtifacts(
  workspaceId: string,
  options: ListArtifactsOptions = {},
): Promise<ArchivedArtifact[]> {
  const session = await getCurrentSession();
  if (!session?.user) return [];

  let query = supabase
    .from("workspace_artifacts")
    .select("id,path,kind,site_slug,cache_key,bytes,content_type,coverage,created_at")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(Math.min(Math.max(options.limit ?? 200, 1), 500));
  if (options.kind) query = query.eq("kind", options.kind);
  if (options.siteSlug) query = query.eq("site_slug", options.siteSlug);

  const { data, error } = await query;
  if (error) throw error;
  return ((data ?? []) as ArtifactRow[]).map(toArtifact);
}

/** The object's key inside the bucket, built the way the engine builds it. */
export function artifactPath(input: {
  workspaceId: string;
  kind: ArtifactKind;
  siteSlug: string;
  cacheKey: string;
  name: string;
}): string {
  const name = input.name.replace(/^\/+/, "");
  return `${input.workspaceId}/${input.kind}/${input.siteSlug}/${input.cacheKey}/${name}`;
}

export interface PushArtifactInput {
  workspaceId: string;
  /** The bytes, as the browser or the desktop shell holds them. */
  blob: Blob;
  name: string;
  kind: ArtifactKind;
  siteSlug: string;
  cacheKey: string;
  /** The DE Africa coverage this came from, when it came from one. */
  coverage?: string | null;
}

/**
 * Put a local file into the workspace's archive.
 *
 * Bytes first, row second: a row without an object is a dead entry that fails
 * on restore, while an object without a row is merely unlisted and gets picked
 * up by the next push of the same file.
 */
export async function pushArtifact(input: PushArtifactInput): Promise<ArchivedArtifact> {
  const session = await getCurrentSession();
  if (!session?.user) throw new Error("You must be signed in to keep a file in Storage.");

  const path = artifactPath(input);
  const bucket = supabase.storage.from(ARTIFACT_BUCKET);
  const { error: uploadError } = await bucket.upload(path, input.blob, {
    contentType: input.blob.type || "application/octet-stream",
    upsert: true,
  });
  if (uploadError) throw uploadError;

  const { data, error } = await supabase
    .from("workspace_artifacts")
    .upsert(
      {
        workspace_id: input.workspaceId,
        bucket: ARTIFACT_BUCKET,
        path,
        kind: input.kind,
        site_slug: input.siteSlug,
        cache_key: input.cacheKey,
        bytes: input.blob.size,
        content_type: input.blob.type || "application/octet-stream",
        coverage: input.coverage ?? null,
        created_by: session.user.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "bucket,path" },
    )
    .select("id,path,kind,site_slug,cache_key,bytes,content_type,coverage,created_at")
    .single();
  if (error) throw error;
  return toArtifact(data as ArtifactRow);
}

/** A short-lived URL for one archived object. */
export async function artifactDownloadUrl(path: string, expiresInSeconds = 300): Promise<string> {
  const { data, error } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .createSignedUrl(path, expiresInSeconds);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("Storage returned no download URL.");
  return data.signedUrl;
}

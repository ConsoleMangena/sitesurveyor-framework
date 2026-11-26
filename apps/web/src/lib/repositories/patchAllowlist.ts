/**
 * Runtime allowlist for entity patches before they hit the local document
 * store (which later syncs to Postgres). The Update types already constrain
 * keys at compile time; this makes the same guarantee at runtime so a stray
 * key (id, workspace_id, created_by, _deleted, …) can never be written just
 * because it was present on the object.
 */
export function allowlistPatch(
  patch: object,
  columns: readonly string[],
): Record<string, unknown> {
  const source = patch as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of columns) {
    if (key in source && source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

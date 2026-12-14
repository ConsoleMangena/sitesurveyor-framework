/**
 * Pure helpers behind the sandbox's folder view — kept out of `FilesSection.tsx`
 * so that file exports a component and nothing else (React Fast Refresh rule).
 */

import type { FileArtifact, FileDirectory, WorkspaceEntry } from "./types";

export const KIND_ORDER: FileArtifact["kind"][] = [
  "image",
  "table",
  "gis",
  "raster",
  "document",
  "other",
];

export const KIND_LABELS: Record<FileArtifact["kind"], string> = {
  image: "Images",
  table: "Tables",
  gis: "GIS",
  raster: "Rasters",
  document: "Documents",
  other: "Other",
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * True for a GeoTIFF. The engine discovers these from the outputs folder on
 * every `/layers` call, so such a file is already a layer — the panel only has
 * to point at it, never re-import it.
 */
export function isRasterFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".tif") || lower.endsWith(".tiff") || lower.endsWith(".geotiff");
}

/** The workspace path for a file in one of the engine's folders. */
export function filePath(name: string, directory: FileDirectory = "out"): string {
  // The workspace layout puts raw fetches under data/raw.
  return `${directory === "raw" ? "data/raw" : "outputs"}/${name}`;
}

/** A modified time as the file manager shows it: sortable, unambiguous, compact. */
export function formatWhen(mtime: number): string {
  if (!Number.isFinite(mtime) || mtime <= 0) return "—";
  const when = new Date(mtime * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
}

export type WorkspaceSortKey = "name" | "size" | "mtime";

/**
 * The order the file manager lists in. Folders always come first — that is how
 * a file browser reads — and the chosen column orders the rest.
 */
export function sortEntries(
  entries: WorkspaceEntry[],
  key: WorkspaceSortKey,
  direction: "asc" | "desc",
): WorkspaceEntry[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...entries].sort((left, right) => {
    if (left.type !== right.type) return left.type === "dir" ? -1 : 1;
    if (key === "size") return (left.size_bytes - right.size_bytes) * sign;
    if (key === "mtime") return (left.mtime - right.mtime) * sign;
    return left.name.localeCompare(right.name) * sign;
  });
}

/**
 * The workspace path of an entry, which is what the API and the file manager
 * take. The root is the workspace itself, so `outputs/2024/ndvi.tif` is already
 * the whole answer — there is nothing to translate it into.
 */
export function workspacePath(path: string): string | null {
  const trimmed = path.replace(/^\/+|\/+$/g, "");
  return trimmed ? trimmed : null;
}

/** Files grouped by kind, in the order the panel shows them, each sorted by name. */
export function groupFiles(
  files: FileArtifact[],
): { kind: FileArtifact["kind"]; files: FileArtifact[] }[] {
  return KIND_ORDER.map((kind) => ({
    kind,
    files: files
      .filter((file) => file.kind === kind)
      .sort((left, right) => left.name.localeCompare(right.name)),
  })).filter((group) => group.files.length > 0);
}

/**
 * Pure helpers behind the sandbox's folder view — kept out of `FilesSection.tsx`
 * so that file exports a component and nothing else (React Fast Refresh rule).
 */

import type { FileArtifact } from "./types";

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

/** The expression the console takes for a file in the outputs folder. */
export function consoleReference(name: string): string {
  return `cfg.OUT / "${name}"`;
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

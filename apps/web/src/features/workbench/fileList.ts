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

/** The workspace folder an engine directory name stands for. */
export function directoryFolder(directory: FileDirectory = "out"): string {
  // The workspace layout: fetches under data/raw, prepared evidence under
  // data/external, and everything a survey writes under outputs.
  return directory === "raw" ? "data/raw" : directory === "external" ? "data/external" : "outputs";
}

/**
 * The workspace path of a file in one of the engine's folders.
 *
 * Takes either the bare filename (a flat folder, and every call the panel made
 * before the listing went recursive) or the artifact itself, whose `path` is
 * the nested relative one: `data/raw/sentinel-2/2023-06-05/optical_red.tif`.
 */
export function filePath(file: string | FileArtifact, directory: FileDirectory = "out"): string {
  const relative = typeof file === "string" ? file : artifactRelativePath(file);
  return `${directoryFolder(directory)}/${relative}`;
}

/** The workspace path of an artifact, nested folders included. */
export function artifactPath(artifact: FileArtifact, directory: FileDirectory = "out"): string {
  return filePath(artifact, directory);
}

/** The workspace path of a folder itself: `data/raw/sentinel-2/2023-06-05`. */
export function folderPath(folder: string, directory: FileDirectory = "out"): string {
  const base = directoryFolder(directory);
  const trimmed = normalizeFolder(folder);
  return trimmed ? `${base}/${trimmed}` : base;
}

/** How the panel names a group: the folder, or `(top level)` at the root. */
export function folderLabel(folder: string): string {
  const trimmed = normalizeFolder(folder);
  return trimmed ? trimmed : "(top level)";
}

/**
 * A folder as `/files` reports it, with the separators and trailing slashes
 * normalised so two spellings of one folder never make two headings.
 */
function normalizeFolder(folder: string): string {
  return folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

/** How many folders deep a folder is: `""` is 0, `sentinel-2/2023-06-05` is 2. */
function folderDepth(folder: string): number {
  const trimmed = normalizeFolder(folder);
  return trimmed ? trimmed.split("/").length : 0;
}

/**
 * The artifacts grouped by the folder they sit in.
 *
 * Groups come out parent-first — a folder above its own subfolders — then
 * alphabetically, with the top-level group (`""`) leading because it has no
 * parent. Within a group the artifacts are ordered by name, so a scene lists
 * its bands in a stable order whether or not the engine already did.
 */
export function groupByFolder(files: FileArtifact[]): { folder: string; files: FileArtifact[] }[] {
  const groups = new Map<string, FileArtifact[]>();
  for (const file of files) {
    const folder = normalizeFolder(file.folder);
    const entries = groups.get(folder);
    if (entries) entries.push(file);
    else groups.set(folder, [file]);
  }
  return [...groups.entries()]
    .map(([folder, entries]) => ({
      folder,
      files: [...entries].sort(
        (left, right) =>
          left.name.localeCompare(right.name) || left.path.localeCompare(right.path),
      ),
    }))
    .sort(
      (left, right) =>
        folderDepth(left.folder) - folderDepth(right.folder) ||
        left.folder.localeCompare(right.folder),
    );
}

/**
 * The artifacts a search box keeps.
 *
 * The query is matched against the basename *and* the relative path, so a
 * folder segment finds a whole scene (`2023-06` → every band of that overpass)
 * as readily as a filename finds one band.
 */
export function filterArtifacts(files: FileArtifact[], query: string): FileArtifact[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return files;
  return files.filter(
    (file) =>
      file.name.toLowerCase().includes(needle) ||
      artifactRelativePath(file).toLowerCase().includes(needle),
  );
}

/** The path the engine gave an artifact, falling back to its name if it had none. */
function artifactRelativePath(artifact: FileArtifact): string {
  return artifact.path || artifact.name;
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

/**
 * The sandbox's folder view: what the engine has written, under the layer tree.
 *
 * Layers are inputs; this is the other half of the workspace — the outputs folder
 * surveys and exports write into. It exists so a file the analyst just made can be
 * reached without leaving the sandbox, and so each row can copy that file's path in
 * the workspace (`outputs/ndvi.png`) instead of making someone hunt for it.
 */

import { ChevronDown, FolderOpen, Loader2, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import {
  KIND_LABELS,
  artifactPath,
  filterArtifacts,
  folderLabel,
  folderPath,
  formatBytes,
  groupByFolder,
  groupFiles,
  isRasterFileName,
} from "./fileList";
import type { FileArtifact, FileDirectory } from "./types";
import { isVectorFileName, parseVectorText } from "./vectors";
import ArchiveSection from "./ArchiveSection";
import FileRow from "./FileRow";
import { engineWorkspaceId } from "@/lib/activeWorkspace";
import { pushArtifact } from "@/lib/repositories/artifacts";
import { useWorkbenchStore } from "./workbench-store";

export default function FilesSection() {
  const api = useWorkbenchStore((s) => s.api);
  const job = useWorkbenchStore((s) => s.job);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const workspaceId = engineWorkspaceId();
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const addVector = useWorkbenchStore((s) => s.addVector);
  const reloadLayers = useWorkbenchStore((s) => s.reloadLayers);
  const revealLayer = useWorkbenchStore((s) => s.revealLayer);
  const openFileManager = useWorkbenchStore((s) => s.openFileManager);
  const setStyle = useWorkbenchStore((s) => s.setStyle);

  const [produced, setProduced] = useState<FileArtifact[]>([]);
  // What a fetch downloaded: the DEM, land cover, optical and rainfall the
  // engines actually read. It lives in `cfg.RAW`, which used to be reachable
  // only through the file manager — the analyst had to hunt for the inputs a
  // survey just used.
  const [fetched, setFetched] = useState<FileArtifact[]>([]);
  // Evidence the operator prepared, which a method reads from
  // `cfg.EXTERNAL`: a survey never writes there, so this folder was
  // reachable only through the file manager.
  const [prepared, setPrepared] = useState<FileArtifact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the operator is looking for. Matched against the relative path as well
  // as the basename, so a scene folder (`sentinel-2/2023-06-05`) is a query of
  // its own now that a fetch files its bands in one.
  const [query, setQuery] = useState("");
  // Folded like the layer groups: the sidebar opens as a table of contents.
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [revealing, setRevealing] = useState<string | null>(null);
  const [keeping, setKeeping] = useState<string | null>(null);
  // Bumped after a push so the archive list below re-reads the index.
  const [archiveKey, setArchiveKey] = useState(0);
  const previousJob = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      const [outputs, inputs, external] = await Promise.all([
        api.files("out"),
        api.files("raw").catch(() => [] as FileArtifact[]),
        api.files("external").catch(() => [] as FileArtifact[]),
      ]);
      setProduced(outputs);
      setFetched(inputs);
      setPrepared(external);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }, [api]);

  // A run or an export just finished: the folder changed under us.
  const jobStatus = job?.status ?? null;
  useEffect(() => {
    const finished = jobStatus === "done" || jobStatus === "error";
    const wasRunning = previousJob.current === "running" || previousJob.current === "queued";
    previousJob.current = jobStatus;
    if (!finished || !wasRunning) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [jobStatus, load]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const totalBytes = [...produced, ...fetched, ...prepared].reduce(
    (sum, file) => sum + Math.max(0, file.size_bytes),
    0,
  );
  // The three folders the engine serves, in the order the panel shows them.
  const folders = [
    { directory: "out" as const, label: "Outputs", list: produced },
    { directory: "raw" as const, label: "Fetched data", list: fetched },
    { directory: "external" as const, label: "Prepared", list: prepared },
  ];
  const total = produced.length + fetched.length + prepared.length;
  // Counted after the search, so an empty panel can say the query is why.
  const matching = folders.reduce(
    (sum, folder) => sum + filterArtifacts(folder.list, query).length,
    0,
  );

  const copy = async (text: string, marker: string, note: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(marker);
      window.setTimeout(() => setCopied((current) => (current === marker ? null : current)), 1500);
      appendLog(note);
    } catch (failure) {
      appendLog(`!! could not copy: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
  };

  /** The engine's {"detail": ...} sentence, not a bare status code. */
  const fileError = async (response: Response, target: string): Promise<Error> => {
    let detail = "";
    try {
      const payload = (await response.json()) as { detail?: string };
      detail = payload.detail ? ` — ${payload.detail}` : "";
    } catch {
      detail = ` ${response.statusText}`;
    }
    return new Error(`/files/${target} → HTTP ${response.status}${detail}`);
  };

  /**
   * Downloads read the artifact's relative path — a fetched band is filed under
   * its scene now — while the file keeps its basename on this machine.
   */
  const save = async (file: FileArtifact, directory: FileDirectory, key: string) => {
    if (!api) return;
    const name = file.name;
    setSaving(key);
    try {
      const response = await fetch(api.fileUrl(file.path, directory));
      if (!response.ok) throw await fileError(response, file.path);
      const blob = await response.blob();
      if (canSaveNatively()) {
        await saveBlobNatively(blob, name);
      } else {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        URL.revokeObjectURL(url);
      }
    } catch (failure) {
      appendLog(`!! could not save ${name}: ${failure instanceof Error ? failure.message : String(failure)}`);
    } finally {
      setSaving(null);
    }
  };

  /**
   * A GeoJSON/KML the engine already holds becomes a canvas layer, the same
   * layer the picker in Your vectors adds — the folder is a source of layers,
   * not only of files to copy into the console.
   */
  const addToLayers = async (file: FileArtifact, directory: FileDirectory, key: string) => {
    if (!api) return;
    const name = file.name;
    setAdding(key);
    try {
      const response = await fetch(api.fileUrl(file.path, directory));
      if (!response.ok) throw await fileError(response, file.path);
      const vector = parseVectorText(await response.text(), name);
      addVector(vector);
      appendLog(`vector layer added: ${vector.name} (${vector.featureCount} features)`);
    } catch (failure) {
      appendLog(
        `!! could not add ${name} as a layer: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    } finally {
      setAdding(null);
    }
  };

  /**
   * A GeoTIFF in the folder is already a layer — the engine discovers the
   * outputs folder on every `/layers` call — so this only fetches the list
   * again, puts the layer on the map and points the tree at its row. Nothing is
   * copied: one file, one layer.
   */
  const showInLayers = async (name: string, key: string) => {
    setRevealing(key);
    try {
      await reloadLayers();
      const layer = useWorkbenchStore
        .getState()
        .layers.find((candidate) => candidate.group === "output" && candidate.name === name);
      if (!layer) {
        appendLog(`!! ${name} is not a raster the engine can read as a layer`);
        return;
      }
      setStyle(layer.id, { visible: true });
      revealLayer(layer.id);
      appendLog(`layer shown: ${name}`);
    } catch (failure) {
      appendLog(
        `!! could not reload the layer list: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    } finally {
      setRevealing(null);
    }
  };

  /**
   * Keep a file that is only on this disk in the workspace's archive.
   *
   * A hosted engine archives its own fetches and runs. A desktop sidecar cannot
   * — it has no service role and no platform — so this is the one way a file
   * made on a laptop survives that laptop. The bytes go up with the user's own
   * token, under a path the bucket policy ties to their workspace.
   */
  const keepInStorage = async (file: FileArtifact, directory: FileDirectory, key: string) => {
    if (!api || !workspaceId) return;
    if (!aoi?.slug || !aoi.cache_key) {
      appendLog("!! set an AOI before keeping a file — the archive path is per site");
      return;
    }
    const name = file.name;
    setKeeping(key);
    try {
      const response = await fetch(api.fileUrl(file.path, directory));
      if (!response.ok) throw await fileError(response, file.path);
      const blob = await response.blob();
      const stored = await pushArtifact({
        workspaceId,
        blob,
        name,
        kind: directory === "raw" ? "raw" : "output",
        siteSlug: aoi.slug,
        cacheKey: aoi.cache_key,
      });
      appendLog(`kept ${stored.name} in Storage (${formatBytes(stored.bytes)})`);
      setArchiveKey((current) => current + 1);
    } catch (failure) {
      appendLog(
        `!! could not keep ${name} in Storage: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    } finally {
      setKeeping(null);
    }
  };

  return (
    <section className="shrink-0 border-t border-border">
      <div className="flex items-center gap-1 bg-muted/40 px-2 py-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 flex-1 items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn("h-3 w-3 shrink-0 transition-transform", !open && "-rotate-90")} />
          <span className="truncate">Files</span>
          <span className="ms-1 font-mono text-[9px] tabular-nums opacity-70">
            {total === 0 ? "empty" : `${total} · ${formatBytes(totalBytes)}`}
          </span>
        </button>
        <button
          type="button"
          aria-label="Browse workspace files"
          title="Open the workspace file manager — folders, upload, rename, delete"
          onClick={() => openFileManager("")}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <FolderOpen className="h-3 w-3" />
        </button>
        <button
          type="button"
          aria-label="Refresh files"
          title="Reload the outputs folder from the engine"
          onClick={() => void load()}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCw className="h-3 w-3" />}
        </button>
      </div>

      {open ? (
        <>
          {total === 0 ? null : (
            <div className="px-2 pb-1 pt-1.5">
              <input
                type="search"
                value={query}
                aria-label="Search files"
                placeholder="Search folders and files"
                onChange={(event) => setQuery(event.target.value)}
                className="w-full rounded border border-border bg-background px-2 py-0.5 text-[10px] text-foreground placeholder:text-muted-foreground/70 focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>
          )}
          <div className="max-h-60 overflow-y-auto pb-2">
            {error ? (
              <p role="alert" className="px-3 py-1 text-[10px] text-red-600 dark:text-red-400">
                {error}
              </p>
            ) : total === 0 ? null : matching === 0 ? (
              <p className="px-3 py-1 text-[10px] text-muted-foreground">
                no file matches <span className="font-mono">{query}</span>
              </p>
            ) : (
              folders.map(({ directory, label, list }) => {
                const visible = filterArtifacts(list, query);
                if (visible.length === 0) return null;
                return (
                  <div key={directory}>
                    <p className="px-3 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {label}
                      <span className="ms-1 font-mono tabular-nums opacity-60">
                        {visible.length}
                      </span>
                    </p>
                    {/* A fetch files each product under what it is and when it
                        was taken, so the panel is a tree of folders now: one
                        heading per folder, deepest last, the top level first. */}
                    {groupByFolder(visible).map((folder) => (
                      <div key={`${directory}-${folder.folder}`}>
                        <p
                          title={folderPath(folder.folder, directory)}
                          className="truncate px-3 pb-0.5 font-mono text-[9px] tracking-wide text-muted-foreground/90"
                        >
                          {folderLabel(folder.folder)}
                          <span className="ms-1 tabular-nums opacity-60">
                            {folder.files.length}
                          </span>
                        </p>
                        {groupFiles(folder.files).map((group) => (
                          <div key={`${directory}-${folder.folder}-${group.kind}`}>
                            <p className="px-3 pb-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/60">
                              {KIND_LABELS[group.kind]}
                            </p>
                            {group.files.map((file) => {
                              // Two folders can hold a file of the same name, so
                              // the row is keyed by the path the engine sent.
                              const key = `${directory}:${file.path}`;
                              const reference = artifactPath(file, directory);
                              return (
                                <FileRow
                                  key={key}
                                  file={file}
                                  directory={directory}
                                  canKeep={Boolean(workspaceId && aoi?.cache_key)}
                                  canShowInLayers={
                                    directory === "out" && isRasterFileName(file.name)
                                  }
                                  canAddToLayers={isVectorFileName(file.name)}
                                  copied={copied === key}
                                  keeping={keeping === key}
                                  revealing={revealing === key}
                                  adding={adding === key}
                                  saving={saving === key}
                                  onCopy={() => {
                                    void copy(reference, key, `copied ${reference}`);
                                  }}
                                  onKeep={() => void keepInStorage(file, directory, key)}
                                  onShowInLayers={() => void showInLayers(file.name, key)}
                                  onAddToLayers={() => void addToLayers(file, directory, key)}
                                  onSave={() => void save(file, directory, key)}
                                />
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                );
              })
            )}
          </div>

          {/* What survives the container: the same panel, the other half of
              the story — files that live in Storage rather than on this disk. */}
          <ArchiveSection
            api={api}
            workspaceId={workspaceId}
            reloadKey={archiveKey}
            onRestored={() => void load()}
            onNote={appendLog}
          />
        </>
      ) : null}
    </section>
  );
}

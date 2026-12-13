/**
 * The sandbox's folder view: what the engine has written, under the layer tree.
 *
 * Layers are inputs; this is the other half of the workspace — the outputs folder
 * the console, the survey runs and the exports write into. It exists so a file the
 * analyst just made can be reached without leaving the sandbox: every row can copy
 * the Python expression that refers to it (`cfg.OUT / "ndvi.png"`), which is the
 * form the console actually takes, and the three workspace folders are one click
 * away for the same reason.
 */

import {
  ChevronDown,
  ClipboardCheck,
  Copy,
  Download,
  Eye,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  Loader2,
  Map,
  Mountain,
  RotateCw,
  UploadCloud,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import {
  KIND_LABELS,
  consoleReference,
  formatBytes,
  groupFiles,
  isRasterFileName,
} from "./fileList";
import type { FileArtifact } from "./types";
import { isVectorFileName, parseVectorText } from "./vectors";
import ArchiveSection from "./ArchiveSection";
import { engineWorkspaceId } from "@/lib/activeWorkspace";
import { pushArtifact } from "@/lib/repositories/artifacts";
import { useWorkbenchStore } from "./workbench-store";

function KindIcon({ kind }: { kind: FileArtifact["kind"] }) {
  const className = "h-3 w-3 shrink-0 text-muted-foreground";
  if (kind === "image") return <FileImage className={className} />;
  if (kind === "table") return <FileSpreadsheet className={className} />;
  if (kind === "gis") return <Map className={className} />;
  if (kind === "raster") return <Mountain className={className} />;
  if (kind === "document") return <FileText className={className} />;
  return <FolderOpen className={className} />;
}

export default function FilesSection() {
  const api = useWorkbenchStore((s) => s.api);
  const job = useWorkbenchStore((s) => s.job);
  const dirs = useWorkbenchStore((s) => s.health?.dirs);
  const aoi = useWorkbenchStore((s) => s.health?.aoi);
  const workspaceId = engineWorkspaceId();
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const addVector = useWorkbenchStore((s) => s.addVector);
  const reloadLayers = useWorkbenchStore((s) => s.reloadLayers);
  const revealLayer = useWorkbenchStore((s) => s.revealLayer);
  const openFileManager = useWorkbenchStore((s) => s.openFileManager);
  const setStyle = useWorkbenchStore((s) => s.setStyle);

  const [files, setFiles] = useState<FileArtifact[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
      setFiles(await api.files());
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

  const groups = useMemo(() => groupFiles(files), [files]);
  const totalBytes = files.reduce((sum, file) => sum + Math.max(0, file.size_bytes), 0);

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

  const save = async (name: string) => {
    if (!api) return;
    setSaving(name);
    try {
      const response = await fetch(api.fileUrl(name));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
  const addToLayers = async (name: string) => {
    if (!api) return;
    setAdding(name);
    try {
      const response = await fetch(api.fileUrl(name));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
  const showInLayers = async (name: string) => {
    setRevealing(name);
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
  const keepInStorage = async (name: string) => {
    if (!api || !workspaceId) return;
    if (!aoi?.slug || !aoi.cache_key) {
      appendLog("!! set an AOI before keeping a file — the archive path is per site");
      return;
    }
    setKeeping(name);
    try {
      const response = await fetch(api.fileUrl(name));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const stored = await pushArtifact({
        workspaceId,
        blob,
        name,
        kind: "output",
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

  const folders: { label: string; expression: string; path: string | undefined }[] = [
    { label: "outputs", expression: "cfg.OUT", path: dirs?.out },
    { label: "raw", expression: "cfg.RAW", path: dirs?.raw },
    { label: "external", expression: "cfg.EXTERNAL", path: dirs?.external },
  ];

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
            {files.length === 0 ? "empty" : `${files.length} · ${formatBytes(totalBytes)}`}
          </span>
        </button>
        <button
          type="button"
          aria-label="Browse workspace files"
          title="Open the workspace file manager — folders, upload, rename, delete"
          onClick={() => openFileManager("outputs")}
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
          <div className="flex flex-wrap gap-1 px-2 py-1.5">
            {folders.map((folder) => (
              <button
                key={folder.expression}
                type="button"
                title={folder.path ? `${folder.expression} — ${folder.path}` : folder.expression}
                aria-label={`Copy ${folder.expression}`}
                onClick={() => {
                  void copy(folder.expression, folder.expression, `copied ${folder.expression} — paste it in the console`);
                }}
                className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {copied === folder.expression ? (
                  <ClipboardCheck className="h-3 w-3 text-green-600 dark:text-green-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {folder.expression}
              </button>
            ))}
          </div>

          <div className="max-h-60 overflow-y-auto pb-2">
            {error ? (
              <p role="alert" className="px-3 py-1 text-[10px] text-red-600 dark:text-red-400">
                {error}
              </p>
            ) : groups.length === 0 ? (
              <p className="px-3 py-2 text-[10px] text-muted-foreground">
                No files yet — reference one as <code className="font-mono">cfg.OUT / &quot;name&quot;</code>.
              </p>
            ) : (
              groups.map((group) => (
                <div key={group.kind}>
                  <p className="px-3 pb-0.5 pt-1.5 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {KIND_LABELS[group.kind]}
                  </p>
                  {group.files.map((file) => (
                    <div
                      key={file.name}
                      className="group flex items-center gap-1 px-3 py-0.5 hover:bg-accent/40"
                    >
                      <KindIcon kind={file.kind} />
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
                        title={consoleReference(file.name)}
                      >
                        {file.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                        {formatBytes(file.size_bytes)}
                      </span>
                      <button
                        type="button"
                        aria-label={`Copy console reference for ${file.name}`}
                        title={`Copy ${consoleReference(file.name)}`}
                        onClick={() => {
                          void copy(
                            consoleReference(file.name),
                            file.name,
                            `copied ${consoleReference(file.name)} — paste it in the console`,
                          );
                        }}
                        className={cn(
                          "shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground",
                          copied === file.name && "text-green-600 dark:text-green-400",
                        )}
                      >
                        {copied === file.name ? (
                          <ClipboardCheck className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                      {workspaceId && aoi?.cache_key ? (
                        <button
                          type="button"
                          aria-label={`Keep ${file.name} in Storage`}
                          title="Upload this file to the workspace's archive — it outlives this machine"
                          disabled={keeping === file.name}
                          onClick={() => void keepInStorage(file.name)}
                          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                        >
                          {keeping === file.name ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <UploadCloud className="h-3 w-3" />
                          )}
                        </button>
                      ) : null}
                      {isRasterFileName(file.name) ? (
                        <button
                          type="button"
                          aria-label={`Show ${file.name} in layers`}
                          title={`Show ${file.name} in the layer tree — it is already a layer`}
                          onClick={() => void showInLayers(file.name)}
                          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          {revealing === file.name ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Eye className="h-3 w-3" />
                          )}
                        </button>
                      ) : null}
                      {isVectorFileName(file.name) ? (
                        <button
                          type="button"
                          aria-label={`Add ${file.name} to layers`}
                          title={`Add ${file.name} to the layers on the map`}
                          onClick={() => void addToLayers(file.name)}
                          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          {adding === file.name ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Layers className="h-3 w-3" />
                          )}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        aria-label={`Save ${file.name}`}
                        title={`Save ${file.name} to this machine`}
                        onClick={() => void save(file.name)}
                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        {saving === file.name ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              ))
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

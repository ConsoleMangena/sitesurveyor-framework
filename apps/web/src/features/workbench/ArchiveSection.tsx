/**
 * The other half of the Files panel: what the workspace holds in Storage.
 *
 * A hosted engine's disk is a cache — a redeploy empties it, and the survey
 * that produced a file may have run in a container that no longer exists. The
 * archive is where those files still are, so this lists them next to the folder
 * and puts one back on demand.
 *
 * The listing comes from the table (row-level security scopes it to the
 * caller's membership), not from the engine: a desktop sidecar has no service
 * role and could not answer, but the person signed in can. Restoring still goes
 * through the engine, because the file has to land on the engine's disk — and
 * when the engine cannot reach Storage itself (the sidecar case) the bytes take
 * the long way round: signed URL, then an upload into the workspace folder.
 */

import { Archive, Download, Loader2, RotateCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  artifactDownloadUrl,
  listArchivedArtifacts,
  type ArchivedArtifact,
} from "@/lib/repositories/artifacts";
import type { EngineApi } from "./engineApi";
import { formatBytes } from "./fileList";

const KIND_LABELS: Record<ArchivedArtifact["kind"], string> = {
  raw: "input",
  output: "output",
  deliverable: "deliverable",
};

export default function ArchiveSection({
  api,
  workspaceId,
  reloadKey = 0,
  onRestored,
  onNote,
}: {
  api: EngineApi | null;
  /** The signed-in user's workspace; the archive is unreadable without one. */
  workspaceId: string | null;
  /** Bumped by a push elsewhere in the panel, to re-read the index. */
  reloadKey?: number;
  /** A file appeared in the folder the panel already lists. */
  onRestored: () => void;
  /** Put a line in the engine log, the way the rest of the panel reports. */
  onNote: (line: string) => void;
}) {
  const [items, setItems] = useState<ArchivedArtifact[]>([]);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) {
      setItems([]);
      return;
    }
    setBusy(true);
    try {
      setItems(await listArchivedArtifacts(workspaceId));
    } catch {
      // A signed-out or offline client is not an error the analyst can act on;
      // the folder above still works.
      setItems([]);
    } finally {
      setBusy(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load, reloadKey]);

  const fetchBlob = async (path: string): Promise<Blob> => {
    const url = await artifactDownloadUrl(path);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.blob();
  };

  const restore = async (file: ArchivedArtifact) => {
    if (!api) return;
    setRestoring(file.path);
    try {
      try {
        const restored = await api.restoreArtifact(file.path);
        onNote(`restored ${restored.name} → ${restored.path}`);
      } catch {
        // The engine has no platform of its own (a desktop sidecar): bring the
        // bytes down here and hand them to the folder that is right here.
        const blob = await fetchBlob(file.path);
        const folder = file.kind === "raw" ? "raw" : "outputs";
        await api.uploadWorkspaceFile(folder, new File([blob], file.name, { type: blob.type }));
        onNote(`restored ${file.name} → ${folder}/${file.name}`);
      }
      onRestored();
    } catch (failure) {
      onNote(
        `!! could not restore ${file.name}: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    } finally {
      setRestoring(null);
    }
  };

  // An empty archive is noise next to a folder that already says "empty".
  if (!workspaceId || items.length === 0) return null;

  return (
    <div className="border-t border-border/60">
      <div className="flex items-center gap-1 px-3 pt-1.5">
        <Archive className="h-3 w-3 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
          Storage archive
        </p>
        <span className="font-mono text-[9px] tabular-nums text-muted-foreground opacity-70">
          {items.length}
        </span>
        <button
          type="button"
          aria-label="Refresh the archive"
          title="Ask Storage what this workspace holds"
          onClick={() => void load()}
          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCw className="h-3 w-3" />}
        </button>
      </div>
      <div className="max-h-40 overflow-y-auto pb-1.5">
        {items.map((file) => (
          <div
            key={file.path}
            className="group flex items-center gap-1 px-3 py-0.5 hover:bg-accent/40"
            title={file.coverage ? `${file.name} — ${file.coverage}` : file.name}
          >
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
              {file.name}
            </span>
            <span className="shrink-0 rounded border border-border px-1 text-[9px] uppercase tracking-wide text-muted-foreground">
              {KIND_LABELS[file.kind]}
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
              {formatBytes(file.bytes)}
            </span>
            <button
              type="button"
              aria-label={`Restore ${file.name} into the folder`}
              title="Put this file back where cfg.RAW / cfg.OUT points"
              disabled={restoring === file.path}
              onClick={() => void restore(file)}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            >
              {restoring === file.path ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Download className="h-3 w-3" />
              )}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

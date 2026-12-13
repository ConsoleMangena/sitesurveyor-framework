/**
 * The workspace file manager: the sandbox's folders as a browser, in the form a
 * data sandbox puts them in — a path bar, columns you can sort, and the actions
 * you take on a file (open, upload, rename, delete, download).
 *
 * It edits the workspace the engine owns — outputs, raw, external, scripts —
 * and never leaves it: the engine resolves every path and refuses an escape, so
 * this panel can be optimistic about navigation and still safe.
 */

import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileImage,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderPlus,
  Layers,
  Loader2,
  Map,
  Mountain,
  Pencil,
  RotateCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  formatBytes,
  formatWhen,
  sortEntries,
  workspaceConsoleReference,
  type WorkspaceSortKey,
} from "./fileList";
import type { WorkspaceEntry, WorkspaceListing } from "./types";
import { useWorkbenchStore } from "./workbench-store";

function KindIcon({ entry }: { entry: WorkspaceEntry }) {
  const className = "h-3.5 w-3.5 shrink-0 text-muted-foreground";
  if (entry.type === "dir") return <FolderOpen className={cn(className, "text-amber-600 dark:text-amber-400")} />;
  if (entry.kind === "image") return <FileImage className={className} />;
  if (entry.kind === "table") return <FileSpreadsheet className={className} />;
  if (entry.kind === "gis") return <Map className={className} />;
  if (entry.kind === "raster") return <Mountain className={className} />;
  if (entry.kind === "document") return <FileText className={className} />;
  return <Layers className={className} />;
}

/** The arrow in a sortable column header: which way, and whether it is the one. */
function SortMark({ active, direction }: { active: boolean; direction: "asc" | "desc" }) {
  if (!active) return <ChevronDown className="h-3 w-3 opacity-30" aria-hidden />;
  return direction === "asc" ? (
    <ChevronUp className="h-3 w-3" aria-hidden />
  ) : (
    <ChevronDown className="h-3 w-3" aria-hidden />
  );
}

export default function FileManager() {
  const api = useWorkbenchStore((s) => s.api);
  const startPath = useWorkbenchStore((s) => s.fileManagerPath);
  const close = useWorkbenchStore((s) => s.closeFileManager);
  const appendLog = useWorkbenchStore((s) => s.appendLog);

  const [path, setPath] = useState(startPath);
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<WorkspaceSortKey>("name");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<{ path: string; name: string } | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const renameInput = useRef<HTMLInputElement | null>(null);

  const load = useCallback(
    async (target: string) => {
      if (!api) return;
      setLoading(true);
      setError(null);
      try {
        setListing(await api.workspace(target));
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  // Opened on a folder (or the root), then navigated from here on.
  useEffect(() => {
    const timer = window.setTimeout(() => void load(startPath), 0);
    return () => window.clearTimeout(timer);
  }, [load, startPath]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (renaming || creating) {
        setRenaming(null);
        setCreating(false);
        return;
      }
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, creating, renaming]);

  useEffect(() => {
    if (renaming) renameInput.current?.select();
  }, [renaming]);

  const go = async (target: string) => {
    setPath(target);
    setArmed(null);
    await load(target);
  };

  const entries = useMemo(
    () => sortEntries(listing?.entries ?? [], sortKey, sortDirection),
    [listing, sortKey, sortDirection],
  );

  const sortBy = (key: WorkspaceSortKey) => {
    if (key === sortKey) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(key);
    setSortDirection("asc");
  };

  const createFolder = async () => {
    if (!api) return;
    const name = newName.trim();
    if (!name) return;
    setBusy("new-folder");
    setError(null);
    try {
      await api.newWorkspaceFolder(path ? `${path}/${name}` : name);
      appendLog(`folder created: ${path ? `${path}/` : ""}${name}`);
      setCreating(false);
      setNewName("");
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const commitRename = async () => {
    if (!api || !renaming) return;
    const name = renaming.name.trim();
    if (!name || name === renaming.path.split("/").pop()) {
      setRenaming(null);
      return;
    }
    setBusy(renaming.path);
    setError(null);
    try {
      await api.renameWorkspaceEntry(renaming.path, name);
      appendLog(`renamed: ${renaming.path} → ${name}`);
      setRenaming(null);
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (entry: WorkspaceEntry) => {
    if (!api) return;
    if (armed !== entry.path) {
      setArmed(entry.path);
      return;
    }
    setBusy(entry.path);
    setError(null);
    try {
      await api.deleteWorkspaceEntry(entry.path, entry.type === "dir");
      appendLog(`deleted: ${entry.path}`);
      setArmed(null);
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const upload = async (files: FileList | null) => {
    if (!api || !files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        await api.uploadWorkspaceFile(path, file);
        appendLog(`uploaded: ${path ? `${path}/` : ""}${file.name}`);
      }
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setUploading(false);
    }
  };

  const copyPath = async (entry: WorkspaceEntry) => {
    const expression = workspaceConsoleReference(entry.path) ?? entry.path;
    try {
      await navigator.clipboard.writeText(expression);
      setCopied(entry.path);
      window.setTimeout(() => setCopied((current) => (current === entry.path ? null : current)), 1500);
      appendLog(`copied ${expression}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const empty = !loading && entries.length === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Workspace files"
        className="flex h-[min(86dvh,760px)] w-[min(1180px,96vw)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <header className="flex items-center gap-2 border-b border-border px-3 py-2">
          <FolderOpen className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">Workspace files</h2>
          <span className="font-mono text-[10px] text-muted-foreground">
            outputs · raw · external · scripts
          </span>
          <button
            type="button"
            aria-label="Close the file manager"
            title="Close"
            onClick={close}
            className="ms-auto rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
          <button
            type="button"
            aria-label="Go up one folder"
            title="Up one folder"
            disabled={!listing?.parent && path === ""}
            onClick={() => void go(listing?.parent ?? "")}
            className="rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <nav aria-label="Folder path" className="flex min-w-0 flex-wrap items-center gap-0.5 text-[11px]">
            {(listing?.parts ?? [{ name: "Workspace", path: "" }]).map((part, index, all) => (
              <span key={part.path || "root"} className="flex items-center gap-0.5">
                {index > 0 ? <span className="text-muted-foreground/60">/</span> : null}
                <button
                  type="button"
                  onClick={() => void go(part.path)}
                  aria-current={index === all.length - 1 ? "page" : undefined}
                  className={cn(
                    "rounded px-1 py-0.5 hover:bg-accent",
                    index === all.length - 1 ? "font-medium text-foreground" : "text-muted-foreground",
                  )}
                >
                  {part.name}
                </button>
              </span>
            ))}
          </nav>
          <div className="ms-auto flex items-center gap-1">
            <button
              type="button"
              aria-label="Refresh this folder"
              title="Reload this folder"
              onClick={() => void load(path)}
              className="rounded border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              aria-label="New folder"
              title="New folder here"
              onClick={() => {
                setRenaming(null);
                setCreating(true);
                setNewName("");
              }}
              className="flex items-center gap-1 rounded border border-border px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              New folder
            </button>
            <label
              title="Upload files into this folder"
              className="flex cursor-pointer items-center gap-1 rounded border border-border px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              Upload
              <input
                type="file"
                multiple
                aria-label="Upload files into this folder"
                className="hidden"
                onChange={(event) => void upload(event.target.files)}
              />
            </label>
          </div>
        </div>

        {error ? (
          <p role="alert" className="border-b border-border bg-red-500/5 px-3 py-1.5 text-[11px] text-red-600 dark:text-red-400">
            {error}
          </p>
        ) : null}

        <div className="grid grid-cols-[minmax(0,1fr)_88px_132px_104px] items-center gap-2 border-b border-border bg-muted/40 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          <button
            type="button"
            onClick={() => sortBy("name")}
            className="flex items-center gap-1 hover:text-foreground"
          >
            Name
            <SortMark active={sortKey === "name"} direction={sortDirection} />
          </button>
          <button
            type="button"
            onClick={() => sortBy("size")}
            className="flex items-center justify-end gap-1 hover:text-foreground"
          >
            Size
            <SortMark active={sortKey === "size"} direction={sortDirection} />
          </button>
          <button
            type="button"
            onClick={() => sortBy("mtime")}
            className="flex items-center gap-1 hover:text-foreground"
          >
            Modified
            <SortMark active={sortKey === "mtime"} direction={sortDirection} />
          </button>
          <span className="text-right">Actions</span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {creating ? (
            <div className="grid grid-cols-[minmax(0,1fr)_88px_132px_104px] items-center gap-2 border-b border-border/60 bg-accent/20 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <input
                  autoFocus
                  aria-label="New folder name"
                  value={newName}
                  placeholder="folder name"
                  onChange={(event) => setNewName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void createFolder();
                    if (event.key === "Escape") setCreating(false);
                  }}
                  className="w-full rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]"
                />
              </div>
              <span />
              <span />
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  aria-label="Create folder"
                  onClick={() => void createFolder()}
                  disabled={busy === "new-folder" || !newName.trim()}
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent disabled:opacity-40"
                >
                  {busy === "new-folder" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Create"}
                </button>
                <button
                  type="button"
                  aria-label="Cancel new folder"
                  onClick={() => setCreating(false)}
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {!api ? (
            <p className="px-3 py-8 text-center text-[11px] text-muted-foreground">
              The engine is not connected, so there is no workspace to browse yet.
            </p>
          ) : empty ? (
            <p className="px-3 py-8 text-center text-[11px] text-muted-foreground">
              This folder is empty. Upload a file, or write one from the console.
            </p>
          ) : (
            <ul>
              {entries.map((entry) => (
                <li
                  key={entry.path}
                  className="grid grid-cols-[minmax(0,1fr)_88px_132px_104px] items-center gap-2 border-b border-border/40 px-3 py-1 text-[11px] hover:bg-accent/40"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <KindIcon entry={entry} />
                    {renaming?.path === entry.path ? (
                      <input
                        ref={renameInput}
                        autoFocus
                        aria-label={`New name for ${entry.name}`}
                        value={renaming.name}
                        onChange={(event) => setRenaming({ path: entry.path, name: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void commitRename();
                          if (event.key === "Escape") setRenaming(null);
                        }}
                        className="w-full rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]"
                      />
                    ) : entry.type === "dir" ? (
                      <button
                        type="button"
                        onClick={() => void go(entry.path)}
                        className="min-w-0 flex-1 truncate text-left font-mono hover:underline"
                      >
                        {entry.name}
                      </button>
                    ) : (
                      <span className="min-w-0 flex-1 truncate font-mono" title={entry.path}>
                        {entry.name}
                      </span>
                    )}
                  </div>
                  <span className="text-right font-mono text-[10px] tabular-nums text-muted-foreground">
                    {entry.type === "dir" ? "—" : formatBytes(entry.size_bytes)}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                    {formatWhen(entry.mtime)}
                  </span>
                  <div className="flex items-center justify-end gap-0.5">
                    {entry.type === "file" ? (
                      <a
                        href={api?.workspaceDownloadUrl(entry.path) ?? entry.path}
                        download={entry.name}
                        aria-label={`Download ${entry.name}`}
                        title={`Download ${entry.name}`}
                        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                    ) : null}
                    {entry.type === "file" ? (
                      <button
                        type="button"
                        aria-label={`Copy the console path of ${entry.name}`}
                        title={`Copy ${workspaceConsoleReference(entry.path) ?? entry.path}`}
                        onClick={() => void copyPath(entry)}
                        className={cn(
                          "rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground",
                          copied === entry.path && "text-green-600 dark:text-green-400",
                        )}
                      >
                        {copied === entry.path ? <Copy className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5 opacity-70" />}
                      </button>
                    ) : null}
                    {entry.type === "file" ? (
                      <button
                        type="button"
                        aria-label={`Rename ${entry.name}`}
                        title={`Rename ${entry.name}`}
                        onClick={() => setRenaming({ path: entry.path, name: entry.name })}
                        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label={
                        armed === entry.path ? `Confirm delete of ${entry.name}` : `Delete ${entry.name}`
                      }
                      title={armed === entry.path ? "Click again to delete" : `Delete ${entry.name}`}
                      onClick={() => void remove(entry)}
                      className={cn(
                        "rounded p-1 hover:bg-accent",
                        armed === entry.path
                          ? "text-red-600 dark:text-red-400"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {busy === entry.path ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground">
          <span className="font-mono">
            {listing?.entries.length ?? 0} {listing?.entries.length === 1 ? "entry" : "entries"}
          </span>
          <span className="font-mono">/ {path || "workspace"}</span>
          <span className="ms-auto">
            Folders open with a click. Deleting asks twice; a folder is deleted with everything in it.
          </span>
        </footer>
      </div>
    </div>
  );
}

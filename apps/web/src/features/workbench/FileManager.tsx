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
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Folders,
  Layers,
  Loader2,
  Map,
  Mountain,
  Pencil,
  RotateCw,
  Save,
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
  workspacePath,
  type WorkspaceSortKey,
} from "./fileList";
import FilePreview from "./FilePreview";
import type { WorkspaceEntry, WorkspaceListing } from "./types";
import { parseVectorText } from "./vectors";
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

const SORT_LABELS: Record<WorkspaceSortKey, string> = {
  name: "Name",
  size: "Size",
  mtime: "Modified",
};

export default function FileManager() {
  const api = useWorkbenchStore((s) => s.api);
  const startPath = useWorkbenchStore((s) => s.fileManagerPath);
  const close = useWorkbenchStore((s) => s.closeFileManager);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const addVector = useWorkbenchStore((s) => s.addVector);
  const reloadLayers = useWorkbenchStore((s) => s.reloadLayers);
  const revealLayer = useWorkbenchStore((s) => s.revealLayer);
  const setStyle = useWorkbenchStore((s) => s.setStyle);

  const [path, setPath] = useState(startPath);
  const [listing, setListing] = useState<WorkspaceListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<WorkspaceSortKey>("name");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [creating, setCreating] = useState<"folder" | "file" | null>(null);
  const [newName, setNewName] = useState("");
  const [selected, setSelected] = useState<WorkspaceEntry | null>(null);
  const [transfer, setTransfer] = useState<{ entry: WorkspaceEntry; action: "move" | "copy" } | null>(null);
  const [editor, setEditor] = useState<{ path: string; text: string; original: string } | null>(null);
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
      if (editor || transfer || renaming || creating) {
        setRenaming(null);
        setCreating(null);
        setTransfer(null);
        setEditor(null);
        return;
      }
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, creating, editor, renaming, transfer]);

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


  const createEntry = async () => {
    if (!api || !creating) return;
    const name = newName.trim();
    if (!name) return;
    const target = path ? `${path}/${name}` : name;
    setBusy("create");
    setError(null);
    try {
      if (creating === "folder") {
        await api.newWorkspaceFolder(target);
        appendLog(`folder created: ${target}`);
      } else {
        await api.createWorkspaceText(target, "");
        appendLog(`file created: ${target}`);
        // A new file is almost always a file to write in: open it at once.
        setEditor({ path: target, text: "", original: "" });
      }
      setCreating(null);
      setNewName("");
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  /** Move or copy the chosen entry into the folder currently open. */
  const commitTransfer = async () => {
    if (!api || !transfer) return;
    setBusy(transfer.entry.path);
    setError(null);
    try {
      if (transfer.action === "move") await api.moveWorkspaceEntry(transfer.entry.path, path);
      else await api.copyWorkspaceEntry(transfer.entry.path, path);
      appendLog(`${transfer.action === "move" ? "moved" : "copied"} ${transfer.entry.path} → ${path || "workspace"}`);
      setTransfer(null);
      setSelected(null);
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  const openEditor = async (entry: WorkspaceEntry) => {
    if (!api) return;
    setError(null);
    try {
      const payload = await api.readWorkspaceText(entry.path);
      setEditor({ path: entry.path, text: payload.text, original: payload.text });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const saveEditor = async () => {
    if (!api || !editor) return;
    setBusy("save");
    setError(null);
    try {
      await api.saveWorkspaceText(editor.path, editor.text);
      appendLog(`saved: ${editor.path} (${editor.text.length} characters)`);
      setEditor(null);
      await load(path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  };

  /** A vector in the workspace becomes a canvas layer, from the folder tree. */
  const addVectorLayer = async (entry: WorkspaceEntry) => {
    if (!api) return;
    setError(null);
    try {
      const response = await fetch(api.workspaceDownloadUrl(entry.path));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const vector = parseVectorText(await response.text(), entry.name);
      addVector(vector);
      appendLog(`vector layer added: ${vector.name} (${vector.featureCount} features)`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  /** A raster already in outputs is already a layer: point the tree at it. */
  const showLayer = async (entry: WorkspaceEntry) => {
    try {
      await reloadLayers();
      const layer = useWorkbenchStore
        .getState()
        .layers.find((candidate) => candidate.group === "output" && candidate.name === entry.name);
      if (!layer) {
        appendLog(`!! ${entry.name} is not a raster the engine can read as a layer`);
        return;
      }
      setStyle(layer.id, { visible: true });
      revealLayer(layer.id);
      appendLog(`layer shown: ${entry.name}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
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
      setSelected(null);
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
      setSelected(null);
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
    const expression = workspacePath(entry.path) ?? entry.path;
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
      className="fixed inset-0 z-[3000] flex items-center justify-center bg-black/50 p-3"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Workspace files"
        className="flex h-[min(88dvh,820px)] w-[min(1240px,96vw)] flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
      >
        <header className="flex items-center gap-2 border-b border-border px-3 py-2">
          <FolderOpen className="h-4 w-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">Workspace files</h2>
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

        {error ? (
          <p
            role="alert"
            className="border-b border-border bg-red-500/5 px-3 py-1.5 text-[11px] text-red-600 dark:text-red-400"
          >
            {error}
          </p>
        ) : null}

        <div className="grid min-h-0 flex-1 grid-cols-[minmax(260px,300px)_minmax(0,1fr)]">
          {/* The browser: the shape a notebook sidebar has — icons on top, the
              path under them, folders first, and one column of names. */}
          <aside className="flex min-h-0 flex-col border-e border-border">
            <div className="flex items-center gap-0.5 border-b border-border px-2 py-1">
              <button
                type="button"
                aria-label="Go up one folder"
                title="Up one folder"
                disabled={!listing?.parent && path === ""}
                onClick={() => void go(listing?.parent ?? "")}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="Refresh this folder"
                title="Reload this folder"
                onClick={() => void load(path)}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCw className="h-3.5 w-3.5" />
                )}
              </button>
              <span className="mx-1 h-4 w-px bg-border" aria-hidden />
              <button
                type="button"
                aria-label="New folder"
                title="New folder here"
                onClick={() => {
                  setRenaming(null);
                  setCreating("folder");
                  setNewName("");
                }}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label="New file"
                title="New text file here"
                onClick={() => {
                  setRenaming(null);
                  setCreating("file");
                  setNewName("");
                }}
                className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
              </button>
              <label
                title="Upload files into this folder"
                className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span className="sr-only">Upload files into this folder</span>
                <input
                  type="file"
                  multiple
                  aria-label="Upload files into this folder"
                  className="hidden"
                  onChange={(event) => {
                    void upload(event.target.files);
                    event.target.value = "";
                  }}
                />
              </label>
              <button
                type="button"
                aria-label={`Sort by ${SORT_LABELS[sortKey]}`}
                title={`Sorted by ${SORT_LABELS[sortKey].toLowerCase()}, ${sortDirection === "asc" ? "ascending" : "descending"} — click to change`}
                onClick={() => {
                  const order: WorkspaceSortKey[] = ["name", "size", "mtime"];
                  const next = order[(order.indexOf(sortKey) + 1) % order.length];
                  if (next === sortKey) {
                    // Same key again: flip the direction instead of ignoring.
                    setSortDirection((direction) => (direction === "asc" ? "desc" : "asc"));
                    return;
                  }
                  setSortKey(next);
                  setSortDirection("asc");
                }}
                className="ms-auto flex items-center gap-0.5 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {SORT_LABELS[sortKey]}
                <SortMark active direction={sortDirection} />
              </button>
            </div>

            <nav
              aria-label="Folder path"
              className="flex min-w-0 flex-wrap items-center gap-0.5 border-b border-border px-2 py-1 text-[11px]"
            >
              {(listing?.parts ?? [{ name: "Workspace", path: "" }]).map((part, index, all) => (
                <span key={part.path || "root"} className="flex items-center gap-0.5">
                  {index > 0 ? <span className="text-muted-foreground/60">/</span> : null}
                  <button
                    type="button"
                    onClick={() => void go(part.path)}
                    aria-current={index === all.length - 1 ? "page" : undefined}
                    className={cn(
                      "max-w-[10rem] truncate rounded px-1 py-0.5 hover:bg-accent",
                      index === all.length - 1
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {part.name}
                  </button>
                </span>
              ))}
            </nav>

            {transfer ? (
              <div className="border-b border-border bg-primary/5 px-2 py-1.5 text-[10px]">
                <p className="flex items-center gap-1">
                  <FolderInput className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">
                    {transfer.action === "move" ? "Move" : "Copy"}{" "}
                    <span className="font-mono">{transfer.entry.name}</span> here?
                  </span>
                </p>
                <div className="mt-1 flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Confirm ${transfer.action} here`}
                    onClick={() => void commitTransfer()}
                    disabled={busy === transfer.entry.path}
                    className="rounded border border-border bg-background px-1.5 py-0.5 hover:bg-accent disabled:opacity-40"
                  >
                    {busy === transfer.entry.path ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      `${transfer.action === "move" ? "Move" : "Copy"} to /${path || "workspace"}`
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel the transfer"
                    onClick={() => setTransfer(null)}
                    className="rounded border border-border px-1.5 py-0.5 hover:bg-accent"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto">
              {creating ? (
                <div className="flex items-center gap-1 border-b border-border/60 bg-accent/20 px-2 py-1">
                  {creating === "folder" ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  ) : (
                    <FilePlus2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <input
                    autoFocus
                    aria-label={creating === "folder" ? "New folder name" : "New file name"}
                    value={newName}
                    placeholder={creating === "folder" ? "new folder" : "new-file.md"}
                    onChange={(event) => setNewName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void createEntry();
                      if (event.key === "Escape") setCreating(null);
                    }}
                    className="w-full rounded border border-border bg-background px-1 py-0.5 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    aria-label="Create folder"
                    onClick={() => void createEntry()}
                    disabled={busy === "create" || !newName.trim()}
                    className="rounded border border-border px-1 py-0.5 text-[10px] hover:bg-accent disabled:opacity-40"
                  >
                    {busy === "create" ? <Loader2 className="h-3 w-3 animate-spin" /> : "Create"}
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel new entry"
                    onClick={() => setCreating(null)}
                    className="rounded border border-border px-1 py-0.5 text-[10px] hover:bg-accent"
                  >
                    ✕
                  </button>
                </div>
              ) : null}

              {!api ? (
                <p className="px-2 py-6 text-center text-[11px] text-muted-foreground">
                  Engine not connected.
                </p>
              ) : empty ? (
                <p className="px-2 py-6 text-center text-[11px] text-muted-foreground">
                  This folder is empty.
                </p>
              ) : (
                <ul aria-label="Folder contents">
                  {entries.map((entry) => (
                    <li
                      key={entry.path}
                      onClick={() => setSelected(entry)}
                      title={`${entry.path} · ${formatWhen(entry.mtime)}`}
                      className={cn(
                        "group flex cursor-pointer items-center gap-1.5 px-2 py-1 text-[11px] hover:bg-accent/40",
                        selected?.path === entry.path && "bg-accent/70",
                      )}
                    >
                      <KindIcon entry={entry} />
                      {renaming?.path === entry.path ? (
                        <input
                          ref={renameInput}
                          autoFocus
                          aria-label={`New name for ${entry.name}`}
                          value={renaming.name}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) =>
                            setRenaming({ path: entry.path, name: event.target.value })
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter") void commitRename();
                            if (event.key === "Escape") setRenaming(null);
                          }}
                          className="w-full rounded border border-border bg-background px-1 py-0.5 font-mono text-[11px]"
                        />
                      ) : entry.type === "dir" ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelected(entry);
                            void go(entry.path);
                          }}
                          className="min-w-0 flex-1 truncate text-left font-mono hover:underline"
                          title={entry.path}
                        >
                          {entry.name}
                        </button>
                      ) : (
                        <span className="min-w-0 flex-1 truncate font-mono" title={entry.path}>
                          {entry.name}
                        </span>
                      )}
                      {entry.type === "file" ? (
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                          {formatBytes(entry.size_bytes)}
                        </span>
                      ) : null}
                      <span
                        className={cn(
                          "flex shrink-0 items-center gap-0.5 transition-opacity",
                          selected?.path === entry.path
                            ? "opacity-100"
                            : "opacity-0 focus-within:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100",
                        )}
                      >
                        {entry.type === "file" ? (
                          <a
                            href={api?.workspaceDownloadUrl(entry.path) ?? entry.path}
                            download={entry.name}
                            aria-label={`Download ${entry.name}`}
                            title={`Download ${entry.name}`}
                            onClick={(event) => event.stopPropagation()}
                            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <Download className="h-3 w-3" />
                          </a>
                        ) : null}
                        {entry.type === "file" ? (
                          <button
                            type="button"
                            aria-label={`Copy the console path of ${entry.name}`}
                            title={`Copy ${workspacePath(entry.path) ?? entry.path}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              void copyPath(entry);
                            }}
                            className={cn(
                              "rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground",
                              copied === entry.path && "text-green-600 dark:text-green-400",
                            )}
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        ) : null}
                        {entry.type === "file" ? (
                          <button
                            type="button"
                            aria-label={`Rename ${entry.name}`}
                            title={`Rename ${entry.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setRenaming({ path: entry.path, name: entry.name });
                            }}
                            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          aria-label={`Move ${entry.name}`}
                          title={`Move ${entry.name} to another folder`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setArmed(null);
                            setTransfer({ entry, action: "move" });
                          }}
                          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <FolderInput className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Copy ${entry.name}`}
                          title={`Copy ${entry.name} to another folder`}
                          onClick={(event) => {
                            event.stopPropagation();
                            setArmed(null);
                            setTransfer({ entry, action: "copy" });
                          }}
                          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <Folders className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          aria-label={
                            armed === entry.path
                              ? `Confirm delete of ${entry.name}`
                              : `Delete ${entry.name}`
                          }
                          title={armed === entry.path ? "Click again to delete" : `Delete ${entry.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            void remove(entry);
                          }}
                          className={cn(
                            "rounded p-0.5 hover:bg-accent",
                            armed === entry.path
                              ? "text-red-600 dark:text-red-400"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {busy === entry.path ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <p className="border-t border-border px-2 py-1 font-mono text-[10px] text-muted-foreground">
              {listing?.entries.length ?? 0}{" "}
              {listing?.entries.length === 1 ? "entry" : "entries"}
            </p>
          </aside>

          {/* The work area: the editor when a file is open for writing, the
              preview otherwise. */}
          {editor ? (
            <div className="flex min-h-0 flex-col">
              <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
                <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{editor.path}</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {editor.text.length} characters
                  {editor.text !== editor.original ? " · unsaved" : ""}
                </span>
                <button
                  type="button"
                  aria-label="Close the editor without saving"
                  title="Close without saving"
                  onClick={() => setEditor(null)}
                  className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <textarea
                aria-label={`Contents of ${editor.path}`}
                value={editor.text}
                onChange={(event) =>
                  setEditor((current) =>
                    current ? { ...current, text: event.target.value } : current,
                  )
                }
                spellCheck={false}
                className="min-h-0 flex-1 resize-none bg-background p-3 font-mono text-[11px] leading-relaxed outline-none"
              />
              <div className="flex items-center gap-1 border-t border-border px-3 py-1.5">
                <button
                  type="button"
                  aria-label="Save the file"
                  onClick={() => void saveEditor()}
                  disabled={busy === "save" || editor.text === editor.original}
                  className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent disabled:opacity-40"
                >
                  {busy === "save" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  Save
                </button>
              </div>
            </div>
          ) : (
            <FilePreview
              entry={selected}
              api={api}
              onEdit={(entry) => void openEditor(entry)}
              onAddVector={(entry) => void addVectorLayer(entry)}
              onShowLayer={(entry) => void showLayer(entry)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

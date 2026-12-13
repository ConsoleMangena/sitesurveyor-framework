/**
 * The file manager's right-hand pane: what the selected entry is, and what can
 * be done with it here — read a script, look at a map, check a table's columns,
 * or hand the file to the layer tree.
 *
 * It reads; it never writes. The editor beside it is where text changes, so this
 * pane can stay a viewer with no unsaved state of its own.
 */

import { Download, Eye, FileText, Layers, Loader2, SquarePen, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { formatBytes, formatWhen, workspaceConsoleReference } from "./fileList";
import { isImageFileName, isTextFileName, previewText, tablePreview } from "./preview";
import type { WorkspaceEntry } from "./types";
import type { EngineApi } from "./engineApi";

interface FilePreviewProps {
  entry: WorkspaceEntry | null;
  api: EngineApi | null;
  onEdit: (entry: WorkspaceEntry) => void;
  onAddVector: (entry: WorkspaceEntry) => void;
  onShowLayer: (entry: WorkspaceEntry) => void;
}

export default function FilePreview({ entry, api, onEdit, onAddVector, onShowLayer }: FilePreviewProps) {
  // One record per path: what was read, and whether it failed. The value shown
  // is derived from it, so a new selection needs no clearing state writes.
  const [read, setRead] = useState<{ path: string; text: string | null; error: string | null } | null>(
    null,
  );

  const path = entry?.path ?? "";
  const wantsText = Boolean(entry && entry.type === "file" && isTextFileName(entry.name));
  const text = read?.path === path ? read.text : null;
  const error = read?.path === path ? read.error : null;
  const loading = Boolean(wantsText && api && path && read?.path !== path);

  useEffect(() => {
    if (!api || !wantsText || !path) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .readWorkspaceText(path)
        .then((payload) => {
          if (!cancelled) setRead({ path, text: payload.text, error: null });
        })
        .catch((failure: unknown) => {
          if (!cancelled) {
            setRead({
              path,
              text: null,
              error: failure instanceof Error ? failure.message : String(failure),
            });
          }
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, path, wantsText]);

  if (!entry) {
    return (
      <aside className="flex min-h-0 flex-col items-center justify-center gap-2 border-s border-border p-6 text-center">
        <FileText className="h-6 w-6 text-muted-foreground/60" aria-hidden />
        <p className="text-[11px] leading-snug text-muted-foreground">
          Select a file to see what it is. Folders open with a click, files preview here.
        </p>
      </aside>
    );
  }

  const canShowLayer = entry.type === "file" && entry.kind === "raster" && entry.path.startsWith("outputs/") && entry.path.split("/").length === 2;
  const isVector = entry.type === "file" && (entry.name.toLowerCase().endsWith(".geojson") || entry.name.toLowerCase().endsWith(".kml"));
  const expression = workspaceConsoleReference(entry.path);
  const table = !loading && text && entry.name.toLowerCase().endsWith(".csv") ? tablePreview(text) : null;
  const shown = !loading && text && !table ? previewText(text) : null;

  return (
    <aside className="flex min-h-0 flex-col border-s border-border">
      <header className="flex items-center gap-1.5 border-b border-border px-3 py-2">
        <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate font-mono text-[11px]" title={entry.path}>
          {entry.name}
        </h3>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <dl className="grid grid-cols-[62px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px]">
          <dt className="text-muted-foreground">Kind</dt>
          <dd className="font-mono">{entry.kind}</dd>
          <dt className="text-muted-foreground">Size</dt>
          <dd className="font-mono tabular-nums">
            {entry.type === "dir" ? "folder" : formatBytes(entry.size_bytes)}
          </dd>
          <dt className="text-muted-foreground">Modified</dt>
          <dd className="font-mono tabular-nums">{formatWhen(entry.mtime)}</dd>
          <dt className="text-muted-foreground">Path</dt>
          <dd className="break-all font-mono text-[10px]">{entry.path}</dd>
        </dl>

        {expression ? (
          <p className="mt-2 rounded border border-border/70 bg-muted/30 px-1.5 py-1 font-mono text-[10px] break-all">
            {expression}
          </p>
        ) : null}

        <div className="mt-3">
          {entry.type === "dir" ? (
            <p className="text-[11px] text-muted-foreground">
              A folder. Open it to see what is inside.
            </p>
          ) : error ? (
            <p role="alert" className="flex items-start gap-1 text-[11px] text-red-600 dark:text-red-400">
              <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
              {error}
            </p>
          ) : loading ? (
            <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> reading…
            </p>
          ) : isImageFileName(entry.name) && api ? (
            <figure className="space-y-1">
              <img
                src={api.workspaceDownloadUrl(entry.path)}
                alt={entry.name}
                className="max-h-56 w-full rounded border border-border object-contain"
              />
              <figcaption className="text-[10px] text-muted-foreground">as stored in the workspace</figcaption>
            </figure>
          ) : table ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[10px]">
                <thead>
                  <tr>
                    {table.header.map((column) => (
                      <th key={column} className="border-b border-border px-1 py-0.5 text-left font-semibold">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, index) => (
                    <tr key={index}>
                      {row.map((cell, column) => (
                        <td key={column} className="border-b border-border/40 px-1 py-0.5 font-mono">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-[10px] text-muted-foreground">
                first {table.rows.length} row{table.rows.length === 1 ? "" : "s"}
              </p>
            </div>
          ) : shown ? (
            <>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-border/70 bg-muted/30 p-1.5 font-mono text-[10px]">
                {shown.shown}
              </pre>
              {shown.truncated ? (
                <p className="mt-1 text-[10px] text-muted-foreground">
                  showing the first {shown.shown.length} characters — download it for the rest
                </p>
              ) : null}
            </>
          ) : entry.kind === "raster" ? (
            <p className="text-[11px] leading-snug text-muted-foreground">
              A GeoTIFF. Add it to the layer tree to see it on the map.
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">No preview for this kind of file.</p>
          )}
        </div>
      </div>

      <footer className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-1.5">
        {entry.type === "file" ? (
          <a
            href={api?.workspaceDownloadUrl(entry.path) ?? entry.path}
            download={entry.name}
            className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
          >
            <Download className="h-3 w-3" /> Download
          </a>
        ) : null}
        {entry.type === "file" && isTextFileName(entry.name) ? (
          <button
            type="button"
            onClick={() => onEdit(entry)}
            className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
          >
            <SquarePen className="h-3 w-3" /> Edit
          </button>
        ) : null}
        {isVector ? (
          <button
            type="button"
            onClick={() => onAddVector(entry)}
            className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
          >
            <Layers className="h-3 w-3" /> Add to layers
          </button>
        ) : null}
        {canShowLayer ? (
          <button
            type="button"
            onClick={() => onShowLayer(entry)}
            className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-accent"
          >
            <Eye className="h-3 w-3" /> Show in layers
          </button>
        ) : null}
      </footer>
    </aside>
  );
}

/**
 * One row of the Files panel: a name, its size, and what can be done with it.
 *
 * A row is the same whether the file was produced by the workbench or fetched
 * by it — only the folder it came from differs, and that difference is carried
 * by `directory`, which shows up in the console reference (`cfg.RAW` vs
 * `cfg.OUT`) and decides whether "show in layers" makes sense: the layer tree
 * is built from the outputs folder, so a raw coverage has nothing to reveal.
 */

import {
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
  UploadCloud,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { consoleReference, formatBytes } from "./fileList";
import type { FileArtifact, FileDirectory } from "./types";

function KindIcon({ kind }: { kind: FileArtifact["kind"] }) {
  const className = "h-3 w-3 shrink-0 text-muted-foreground";
  if (kind === "image") return <FileImage className={className} />;
  if (kind === "table") return <FileSpreadsheet className={className} />;
  if (kind === "gis") return <Map className={className} />;
  if (kind === "raster") return <Mountain className={className} />;
  if (kind === "document") return <FileText className={className} />;
  return <FolderOpen className={className} />;
}

export default function FileRow({
  file,
  directory,
  canKeep,
  canShowInLayers,
  canAddToLayers,
  copied,
  keeping,
  revealing,
  adding,
  saving,
  onCopy,
  onKeep,
  onShowInLayers,
  onAddToLayers,
  onSave,
}: {
  file: FileArtifact;
  directory: FileDirectory;
  /** Keeping a file needs a workspace and a site to file it under. */
  canKeep: boolean;
  canShowInLayers: boolean;
  canAddToLayers: boolean;
  copied: boolean;
  keeping: boolean;
  revealing: boolean;
  adding: boolean;
  saving: boolean;
  onCopy: () => void;
  onKeep: () => void;
  onShowInLayers: () => void;
  onAddToLayers: () => void;
  onSave: () => void;
}) {
  const reference = consoleReference(file.name, directory);

  return (
    <div className="group flex items-center gap-1 px-3 py-0.5 hover:bg-accent/40">
      <KindIcon kind={file.kind} />
      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground" title={reference}>
        {file.name}
      </span>
      <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
        {formatBytes(file.size_bytes)}
      </span>
      <button
        type="button"
        aria-label={`Copy console reference for ${file.name}`}
        title={`Copy ${reference}`}
        onClick={onCopy}
        className={cn(
          "shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground",
          copied && "text-green-600 dark:text-green-400",
        )}
      >
        {copied ? <ClipboardCheck className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      </button>
      {canKeep ? (
        <button
          type="button"
          aria-label={`Keep ${file.name} in Storage`}
          title="Upload this file to the workspace's archive — it outlives this machine"
          disabled={keeping}
          onClick={onKeep}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        >
          {keeping ? <Loader2 className="h-3 w-3 animate-spin" /> : <UploadCloud className="h-3 w-3" />}
        </button>
      ) : null}
      {canShowInLayers ? (
        <button
          type="button"
          aria-label={`Show ${file.name} in layers`}
          title={`Show ${file.name} in the layer tree — it is already a layer`}
          onClick={onShowInLayers}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {revealing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
        </button>
      ) : null}
      {canAddToLayers ? (
        <button
          type="button"
          aria-label={`Add ${file.name} to layers`}
          title={`Add ${file.name} to the layers on the map`}
          onClick={onAddToLayers}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {adding ? <Loader2 className="h-3 w-3 animate-spin" /> : <Layers className="h-3 w-3" />}
        </button>
      ) : null}
      <button
        type="button"
        aria-label={`Save ${file.name}`}
        title={`Save ${file.name} to this machine`}
        onClick={onSave}
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
      </button>
    </div>
  );
}

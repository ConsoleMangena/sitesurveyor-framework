/**
 * Artifacts the engines wrote, exported through the OS save dialog — the same
 * deliverables the platform ships from the cloud worker, straight off disk.
 */

import { Download } from "lucide-react";
import { useState } from "react";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const KIND_COLORS: Record<string, string> = {
  document: "bg-blue-500/10 text-blue-600 dark:text-blue-400",
  image: "bg-purple-500/10 text-purple-600 dark:text-purple-400",
  table: "bg-green-500/10 text-green-600 dark:text-green-400",
  gis: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  raster: "bg-red-500/10 text-red-600 dark:text-red-400",
  other: "bg-muted text-muted-foreground",
};

export default function FilesPanel() {
  const files = useWorkbenchStore((s) => s.files);
  const api = useWorkbenchStore((s) => s.api);
  const [saving, setSaving] = useState<string | null>(null);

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
    } finally {
      setSaving(null);
    }
  };

  if (files.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-xs text-muted-foreground">
          No artifacts yet — run a survey or generate the dossier.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <table className="w-full border-collapse text-[11px]">
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="px-3 py-1 font-medium">File</th>
            <th className="px-2 py-1 font-medium">Kind</th>
            <th className="px-2 py-1 text-right font-medium">Size</th>
            <th className="px-2 py-1" aria-label="actions" />
          </tr>
        </thead>
        <tbody>
          {files.map((file) => (
            <tr key={file.name} className="border-b border-border/40">
              <td className="px-3 py-1 font-mono">{file.name}</td>
              <td className="px-2 py-1">
                <span className={cn("rounded px-1.5 py-0.5 text-[10px]", KIND_COLORS[file.kind])}>
                  {file.kind}
                </span>
              </td>
              <td className="px-2 py-1 text-right font-mono tabular-nums text-muted-foreground">
                {formatBytes(file.size_bytes)}
              </td>
              <td className="px-2 py-1">
                <button
                  type="button"
                  onClick={() => void save(file.name)}
                  disabled={saving === file.name}
                  className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 hover:bg-accent disabled:opacity-50"
                >
                  <Download className="h-3 w-3" />
                  {saving === file.name ? "saving…" : "save"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

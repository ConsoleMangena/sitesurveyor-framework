/**
 * Artifacts the engines wrote, exported through the OS save dialog — the same
 * deliverables the platform ships from the cloud worker, straight off disk.
 */

import { Download, Rocket } from "lucide-react";
import { useEffect, useState } from "react";
import { canSaveNatively, saveBlobNatively } from "@/lib/desktop/saveFile";
import { cn } from "@/lib/utils";
import { useWorkbenchStore } from "./workbench-store";
import { getMyWorkspaces, type WorkspaceMembershipSummary } from "@/lib/repositories/workspaces";
import { listJobs, type JobWithProject } from "@/lib/repositories/jobs";
import {
  startSurvey,
  SURVEY_CATEGORIES,
} from "@/lib/repositories/satelliteSurveys";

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

/**
 * Promote the sandbox place to a project run: queues the current target,
 * sources, composite and polygon through the platform edge function as a
 * full guided Earth Observation run (all categories, engine defaults), so
 * the cloud worker's run becomes the record of truth in the project. The
 * sandbox itself stays category-free -- choosing categories happens in
 * the Earth Observation flow, not here.
 */
function PromotePanel() {
  const health = useWorkbenchStore((s) => s.health);
  const weights = useWorkbenchStore((s) => s.weights);
  const runSources = useWorkbenchStore((s) => s.runSources);
  const runComposite = useWorkbenchStore((s) => s.runComposite);
  const aoiPolygon = useWorkbenchStore((s) => s.aoiPolygon);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const exportSession = useWorkbenchStore((s) => s.exportSession);
  const sandboxProjectId = useWorkbenchStore((s) => s.projectId);

  const [workspaces, setWorkspaces] = useState<WorkspaceMembershipSummary[]>([]);
  const [jobs, setJobs] = useState<JobWithProject[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [jobId, setJobId] = useState("");
  const [busy, setBusy] = useState(false);
  const [doneRunId, setDoneRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const mine = await getMyWorkspaces();
        if (cancelled) return;
        setWorkspaces(mine);
        if (mine[0] && !workspaceId) setWorkspaceId(mine[0].workspace.id);
      } catch {
        // Signed-out or offline: the panel explains instead of breaking.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await listJobs(workspaceId, { activeOnly: true });
        if (!cancelled) {
          setJobs(loaded);
          if (loaded[0] && !jobId) setJobId(loaded[0].id);
        }
      } catch {
        if (!cancelled) setJobs([]);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const promote = async () => {
    if (!health || !workspaceId || !jobId) return;
    setBusy(true);
    setError(null);
    setDoneRunId(null);
    try {
      const job = jobs.find((j) => j.id === jobId);
      // Attach the session snapshot so the project record shows how this
      // sandbox was set up. Vector payloads can blow the 1 MB edge cap --
      // strip their geometry (keep names/counts) when that would happen.
      let sandboxSession = exportSession() as unknown as Record<string, unknown>;
      if (JSON.stringify(sandboxSession).length > 900_000) {
        sandboxSession = {
          ...sandboxSession,
          vectors: (sandboxSession.vectors as Array<Record<string, unknown>>).map((v) => ({
            name: v.name, featureCount: v.featureCount, data: null,
          })),
        };
      }
      const outcome = await startSurvey({
        workspaceId,
        // The project the Sandbox was opened for wins: the job's own project is
        // a leftover from whenever that job was queued, and an unset one is how
        // a promoted run used to end up belonging to nobody.
        projectId: sandboxProjectId ?? job?.project_id ?? null,
        jobId,
        latitude: health.aoi.lat,
        longitude: health.aoi.lon,
        halfDeg: health.aoi.half_deg,
        categories: [...SURVEY_CATEGORIES],
        clientName: health.client || "Sandbox survey",
        address: "",
        dataSources: Object.keys(runSources).length ? runSources : {},
        composite: runComposite as Record<string, unknown>,
        weights,
        constraints: {},
        aoiPolygon: aoiPolygon,
        sandboxSession,
        priority: 0,
      });
      setDoneRunId(outcome.run.id);
      appendLog(`promoted to project run ${outcome.run.id} (full EO run)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not queue the project run.");
    } finally {
      setBusy(false);
    }
  };

  const selectClass =
    "w-full rounded border border-border bg-background px-1.5 py-1 text-[11px]";

  return (
    <div className="space-y-1.5 border-b border-border px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold">
        <Rocket className="h-3.5 w-3.5 text-primary" /> Promote to a project run
      </p>
      <p className="text-[10px] leading-snug text-muted-foreground">
        Queues this place (target, sources, composite, polygon) as a full
        Earth Observation run on a job — the reproducible record in the
        project. Category choices live in that guided flow.
      </p>
      {workspaces.length === 0 ? (
        <p className="text-[10px] text-muted-foreground">
          Sign in (desktop app) to list your workspaces and jobs here.
        </p>
      ) : (
        <>
          <select
            aria-label="Workspace"
            className={selectClass}
            value={workspaceId}
            onChange={(event) => setWorkspaceId(event.target.value)}
          >
            {workspaces.map((w) => (
              <option key={w.workspace.id} value={w.workspace.id}>{w.workspace.name}</option>
            ))}
          </select>
          <select
            aria-label="Job"
            className={selectClass}
            value={jobId}
            onChange={(event) => setJobId(event.target.value)}
          >
            {jobs.length === 0 ? (
              <option value="">No active jobs in this workspace</option>
            ) : (
              jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.title}{job.project_name ? ` — ${job.project_name}` : ""}
                </option>
              ))
            )}
          </select>
          {error ? (
            <p role="alert" className="rounded bg-red-500/10 px-2 py-1 text-[10px] text-red-600 dark:text-red-400">
              {error}
            </p>
          ) : null}
          {doneRunId ? (
            <p role="status" className="rounded bg-green-500/10 px-2 py-1 text-[10px] text-green-700 dark:text-green-400">
              Queued project run {doneRunId.slice(0, 8)}… — open Earth Observation in the workspace to watch it.
            </p>
          ) : null}
          <button
            type="button"
            disabled={busy || !jobId || !health}
            onClick={() => void promote()}
            className="flex w-full items-center justify-center gap-1.5 rounded bg-primary px-2 py-1.5 text-[11px] font-semibold text-primary-foreground disabled:opacity-50"
          >
            <Rocket className="h-3 w-3" /> {busy ? "Queuing…" : "Queue project run with these settings"}
          </button>
        </>
      )}
    </div>
  );
}

export default function FilesPanel() {
  const files = useWorkbenchStore((s) => s.files);
  const api = useWorkbenchStore((s) => s.api);
  const appendLog = useWorkbenchStore((s) => s.appendLog);
  const [saving, setSaving] = useState<string | null>(null);

  const save = async (name: string) => {
    if (!api) return;
    setSaving(name);
    try {
      const blob = await api.downloadFile(name);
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

  if (files.length === 0) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <PromotePanel />
        <div className="flex flex-1 items-center justify-center">
          <p className="text-xs text-muted-foreground">
            No artifacts yet — run a survey or generate the dossier.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PromotePanel />
      <div className="min-h-0 flex-1 overflow-auto">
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
    </div>
  );
}

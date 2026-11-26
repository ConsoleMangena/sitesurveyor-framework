import { supabase } from "../supabase/client.ts";
import { getCurrentSession } from "../auth/session.ts";
import type { Tables, TablesInsert, TablesUpdate } from "../supabase/types.ts";
import { getLocalDatabase, isUuid, type LocalDb } from "../localDb/db.ts";
import { startWorkspaceSync } from "../localDb/sync.ts";
import { generateLocalId, nowIso, omitNullish } from "../localDb/utils.ts";
import type { JobDocType } from "../localDb/schemas.ts";

import { allowlistPatch } from "./patchAllowlist.ts";

/** Columns a client patch may set on job (id/workspace/created_* are never patchable). */
const JOB_EDITABLE_COLUMNS: readonly string[] = ["description", "job_type", "location", "project_id", "scheduled_end", "scheduled_start", "status", "title"];
const SURVEY_BUCKET = "survey-deliverables";

export type JobRow = Tables<"jobs">;
export type JobInsert = TablesInsert<"jobs">;
export type JobUpdate = TablesUpdate<"jobs">;

export interface JobWithProject extends JobRow {
  project_name: string | null;
}

async function getLocalDb(workspaceId?: string): Promise<LocalDb> {
  const session = await getCurrentSession();
  if (!session?.user) throw new Error("You must be signed in.");

  const db = await getLocalDatabase(session.user.id);
  if (workspaceId) {
    startWorkspaceSync(db, workspaceId);
  }
  return db;
}

function toJobRow(doc: JobDocType): JobRow {
  const { _deleted: _ignored, ...row } = doc;
  void _ignored;
  return row as JobRow;
}

export async function listJobs(
  workspaceId: string,
  options: { activeOnly?: boolean; status?: string; serviceArea?: string; jobType?: string } = {},
): Promise<JobWithProject[]> {
  if (!workspaceId || !isUuid(workspaceId)) return [];

  const session = await getCurrentSession();
  if (!session?.user) return [];

  const db = await getLocalDb(workspaceId);

  const selector: Record<string, unknown> = {
    workspace_id: workspaceId,
    _deleted: false,
  };

  if (options.activeOnly) {
    selector.status = { $ne: "completed" };
  } else if (options.status) {
    selector.status = options.status;
  }

  const [jobDocs, projectDocs, eventDocs] = await Promise.all([
    db.jobs.find({ selector }).sort({ created_at: "desc" }).exec(),
    db.projects
      .find({ selector: { workspace_id: workspaceId, _deleted: false } })
      .exec(),
    db.job_events
      .find({ selector: { workspace_id: workspaceId, _deleted: false } })
      .exec(),
  ]);

  const projectMap = new Map(
    projectDocs.map((d) => [d.id, d.toMutableJSON()]),
  );

  let rows = jobDocs.map((d) => {
    const job = toJobRow(d.toMutableJSON());
    const project = job.project_id ? projectMap.get(job.project_id) : undefined;
    return {
      ...job,
      project_name: project?.name ?? null,
    } as JobWithProject;
  });

  if (options.serviceArea) {
    rows = rows.filter((job) =>
      (job.location ?? "").toLowerCase().includes(options.serviceArea!.toLowerCase()),
    );
  }

  if (options.jobType) {
    rows = rows.filter((job) => job.job_type === options.jobType);
  }

  void eventDocs;
  return rows;
}

export async function getJob(id: string): Promise<JobWithProject | null> {
  if (!id || !isUuid(id)) return null;

  const session = await getCurrentSession();
  if (!session?.user) return null;

  const db = await getLocalDb();

  const doc = await db.jobs.findOne(id).exec();
  if (!doc) return null;

  const row = toJobRow(doc.toMutableJSON());
  const project = row.project_id
    ? (await db.projects.findOne(row.project_id).exec())?.toMutableJSON()
    : undefined;

  return {
    ...row,
    project_name: project?.name ?? null,
  } as JobWithProject;
}

export async function createJob(
  workspaceId: string,
  input: Omit<JobInsert, "workspace_id" | "created_by">,
): Promise<JobRow> {
  const session = await getCurrentSession();
  if (!session?.user) throw new Error("You must be signed in to create a job.");

  const db = await getLocalDb(workspaceId);

  const doc = await db.jobs.insert({
    id: generateLocalId(),
    workspace_id: workspaceId,
    created_by: session.user.id,
    created_at: nowIso(),
    updated_at: nowIso(),
    _deleted: false,
    title: input.title ?? "",
    status: input.status ?? "planned",
    description: input.description ?? undefined,
    job_type: input.job_type ?? undefined,
    location: input.location ?? undefined,
    project_id: input.project_id ?? undefined,
    scheduled_start: input.scheduled_start ?? undefined,
    scheduled_end: input.scheduled_end ?? undefined,
  });

  return toJobRow(doc.toMutableJSON());
}

export async function updateJob(
  id: string,
  patch: JobUpdate,
): Promise<JobRow> {
  const session = await getCurrentSession();
  if (!session?.user) throw new Error("You must be signed in to update a job.");

  const db = await getLocalDb();
  const doc = await db.jobs.findOne(id).exec();
  if (!doc) throw new Error(`Job not found: ${id}`);

  await doc.incrementalPatch({
    ...omitNullish(allowlistPatch(patch, JOB_EDITABLE_COLUMNS)),
    updated_at: nowIso(),
  });

  return toJobRow(doc.toMutableJSON());
}

export async function archiveJob(id: string): Promise<void> {
  const session = await getCurrentSession();
  if (!session?.user) throw new Error("You must be signed in to archive a job.");

  const db = await getLocalDb();
  const doc = await db.jobs.findOne(id).exec();
  if (!doc) throw new Error(`Job not found: ${id}`);

  await doc.incrementalPatch({
    archived_at: nowIso(),
    updated_at: nowIso(),
  });
}


export async function deleteJob(id: string): Promise<void> {
  if (!id || !isUuid(id)) return;
  const session = await getCurrentSession();
  if (!session?.user) throw new Error("You must be signed in to delete a job.");

  // Use the server's job scope rather than trusting an offline/local copy.
  const { data: job, error: jobError } = await supabase
    .from("jobs")
    .select("workspace_id, title")
    .eq("id", id)
    .maybeSingle();
  if (jobError) throw jobError;
  if (!job) throw new Error(`Job not found: ${id}`);
  const workspaceId = job.workspace_id;

  const linkedQuery = supabase
    .from("survey_runs")
    .select("id")
    .eq("workspace_id", workspaceId)
    .or(`job_id.eq.${id},project_id.eq.${id}`);
  const { data: linkedRuns, error: runsError } = await linkedQuery;
  if (runsError) throw runsError;
  const runIds = new Set((linkedRuns ?? []).map((run) => run.id));

  // Preserve the legacy survey cleanup convention: older runs may only carry
  // the job title as client_name. Use an exact equality filter, not interpolated
  // PostgREST filter syntax, so titles containing punctuation stay data.
  if (job.title.trim()) {
    const { data: titleRuns, error: titleError } = await supabase
      .from("survey_runs")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("client_name", job.title.trim());
    if (titleError) throw titleError;
    for (const run of titleRuns ?? []) runIds.add(run.id);
  }

  const surveyIds = [...runIds];
  let storagePaths: string[] = [];
  if (surveyIds.length > 0) {
    const { data: deliverables, error: deliverablesError } = await supabase
      .from("survey_deliverables")
      .select("storage_path")
      .in("run_id", surveyIds);
    if (deliverablesError) throw deliverablesError;
    storagePaths = (deliverables ?? [])
      .map((deliverable) => deliverable.storage_path)
      .filter(Boolean);
  }

  // Storage is not transactional. Remove it first and surface every failure so a
  // failed cleanup leaves the job and all database records available for retry.
  const bucket = supabase.storage.from(SURVEY_BUCKET);
  for (const runId of surveyIds) {
    const prefix = `${workspaceId}/${runId}`;
    const { data: files, error: listError } = await bucket.list(prefix);
    if (listError) throw listError;
    storagePaths.push(...(files ?? [])
      .filter((file) => file.name && file.id !== null)
      .map((file) => `${prefix}/${file.name}`));
  }
  if (storagePaths.length > 0) {
    const { data: removed, error: removeError } = await bucket.remove(
      [...new Set(storagePaths)],
    );
    if (removeError) throw removeError;
    if (!removed) throw new Error(`Could not remove survey files for job: ${id}`);
  }

  const { error: deleteError } = await supabase.rpc("delete_job_transaction", {
    p_workspace_id: workspaceId,
    p_job_id: id,
    p_job_title: job.title,
  });
  if (deleteError) throw deleteError;

  // Only remove the local tombstone after the authoritative delete succeeds.
  const db = await getLocalDb(workspaceId);
  const doc = await db.jobs.findOne(id).exec();
  if (doc) await doc.remove();
}

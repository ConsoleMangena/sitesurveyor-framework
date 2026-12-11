// SiteSurveyor Earth Observation composite workflow tools.
//
// Enforces two strict business policies:
// 1. One survey at a time: exactly one domain category per run, and no concurrent
//    runs while another survey is actively in progress for the workspace.
// 2. Surveying is free: no credits are quoted, checked, charged or refunded, so a
//    launch only needs the operator's confirmation that the specification is right.

import { scopeWrite, workspaceParam } from "./scoping.ts";
import type { Db, CallOpts } from "./workflows.ts";

export const EO_CATEGORIES = ["water", "minerals", "soil", "hazard"] as const;
export type EoCategory = (typeof EO_CATEGORIES)[number];

export const EO_CATEGORY_LABELS: Record<EoCategory, string> = {
  water: "Groundwater & Boreholes",
  minerals: "Mineral Prospectivity & Alteration",
  soil: "Soil & Land Capability",
  hazard: "Natural Hazard & Site Safety",
};

export const COVERAGE_LON: [number, number] = [-30.0, 66.0];
export const COVERAGE_LAT: [number, number] = [-56.0, 41.0];
export const DEFAULT_HALF_DEG = 0.06; // ~13 km bounding box

interface ActiveRunRow {
  id: string;
  status: string;
  stage: string | null;
  progress: number;
  categories: string[];
  created_at: string;
}

/** The ground a run will analyse, measured by the platform. */
interface AreaResult {
  surfaceAreaKm2: number | null;
}

/** Check if this workspace has any survey currently in flight. */
export async function getActiveSurveyRun(
  db: Db,
  opts: CallOpts,
): Promise<ActiveRunRow | null> {
  const owner = scopeWrite(opts.workspaceId);
  if (!owner.ok) return null;

  const path = `survey_runs?select=id,status,stage,progress,categories,created_at&${workspaceParam(
    owner.workspaceId,
  )}&status=in.(queued,acquiring,surveying,publishing)&order=created_at.desc&limit=1`;

  const res = await db.supabaseFetch({
    ...opts,
    method: "GET",
    path,
  });

  if (!res.ok || !Array.isArray(res.json) || res.json.length === 0) {
    return null;
  }
  return res.json[0] as ActiveRunRow;
}

/**
 * 1. Check an Earth Observation survey before it runs:
 *    - Validates single-domain category
 *    - Checks for active in-progress survey lock
 *    - Validates African bounding box coverage
 *    - Measures the ground the run will analyse
 *
 * Nothing is priced and no balance is read: surveying is free.
 */
export async function quoteSatelliteSurvey(
  db: Db,
  opts: CallOpts,
  args: {
    category: string;
    latitude: number;
    longitude: number;
    half_deg?: number;
    client_name?: string;
    notes?: string;
  },
): Promise<string> {
  const owner = scopeWrite(opts.workspaceId);
  if (!owner.ok) return JSON.stringify({ error: owner.error });

  // 1. Enforce single category
  const rawCat = (args.category || "").trim().toLowerCase();
  if (!EO_CATEGORIES.includes(rawCat as EoCategory)) {
    return JSON.stringify({
      can_run: false,
      error: "INVALID_CATEGORY",
      message:
        "Please choose exactly ONE survey type at a time: 'water' (groundwater/boreholes), 'minerals' (multi-mineral exploration), 'hazard' (flood/safety), or 'soil' (land capability).",
    });
  }
  const category = rawCat as EoCategory;
  const categoryLabel = EO_CATEGORY_LABELS[category];

  // 2. Enforce active survey lock
  const activeRun = await getActiveSurveyRun(db, opts);
  if (activeRun) {
    const runningCat = (activeRun.categories?.[0] as EoCategory) || "unknown";
    const runningLabel = EO_CATEGORY_LABELS[runningCat] || runningCat;
    return JSON.stringify({
      can_run: false,
      error: "SURVEY_IN_PROGRESS",
      message: `A ${runningLabel} survey is currently in progress for this workspace (${activeRun.status}: ${activeRun.progress}%). SiteSurveyor enforces one survey at a time. Please wait for it to finish before starting another.`,
      active_survey: {
        id: activeRun.id,
        category: runningCat,
        status: activeRun.status,
        progress: activeRun.progress,
        stage: activeRun.stage,
        created_at: activeRun.created_at,
      },
    });
  }

  // 3. Validate coordinates
  const lat = Number(args.latitude);
  const lon = Number(args.longitude);
  if (!Number.isFinite(lat) || lat < COVERAGE_LAT[0] || lat > COVERAGE_LAT[1]) {
    return JSON.stringify({
      can_run: false,
      error: "OUT_OF_COVERAGE",
      message: `Latitude ${lat} is outside satellite coverage (${COVERAGE_LAT[0]}° to ${COVERAGE_LAT[1]}°).`,
    });
  }
  if (!Number.isFinite(lon) || lon < COVERAGE_LON[0] || lon > COVERAGE_LON[1]) {
    return JSON.stringify({
      can_run: false,
      error: "OUT_OF_COVERAGE",
      message: `Longitude ${lon} is outside satellite coverage (${COVERAGE_LON[0]}° to ${COVERAGE_LON[1]}°).`,
    });
  }

  const halfDeg = Math.min(
    Math.max(Number(args.half_deg) || DEFAULT_HALF_DEG, 0.01),
    0.5,
  );

  // 4. Measure the ground, so the assistant can describe the survey it is about to run
  const area = await measureAreaKm2(db, opts, halfDeg, lat);

  return JSON.stringify({
    can_run: true,
    category,
    category_label: categoryLabel,
    latitude: lat,
    longitude: lon,
    half_deg: halfDeg,
    surface_area_km2: area.surfaceAreaKm2,
    surface_area_ha: area.surfaceAreaKm2 === null ? null : area.surfaceAreaKm2 * 100,
    cost: "free",
    estimated_minutes: 4,
    notes: args.notes || null,
    message: `${categoryLabel} survey at ${lat}, ${lon} covers ${
      area.surfaceAreaKm2 === null ? "an unmeasured area" : `${area.surfaceAreaKm2} km²`
    }. Surveying is free — confirm the specification to launch it.`,
  });
}

/** Ground covered by a run, as the platform measures it. */
async function measureAreaKm2(
  db: Db,
  opts: CallOpts,
  halfDeg: number,
  latitude: number,
): Promise<AreaResult> {
  const res = await db.supabaseFetch({
    ...opts,
    method: "POST",
    path: "rpc/survey_surface_area_km2",
    body: { p_half_deg: halfDeg, p_latitude: latitude },
  });
  if (!res.ok || res.json === null || res.json === undefined) return { surfaceAreaKm2: null };
  const value = Number(res.json);
  return { surfaceAreaKm2: Number.isFinite(value) && value > 0 ? value : null };
}

/**
 * The structured line the assistant copies into its reply so the app's
 * "Open in Satellite Workbench" button navigates with the run's own context
 * instead of dropping the reader on the project picker. The assistant reply
 * persists as plain text (ai_messages.content), so the block is the only
 * handoff channel that survives a history reload — same mechanism as the
 * [ASK] quick-reply chip.
 */
function workbenchHandoff(run: {
  id: string;
  job_id?: string | null;
  project_id?: string | null;
}): {
  handoff: { run_id: string; job_id: string | null; project_id: string | null };
  reply_instructions: string;
} {
  const jobId = run.job_id ?? null;
  const projectId = run.project_id ?? null;
  const parts = [`runId=${run.id}`];
  if (jobId) parts.push(`jobId=${jobId}`);
  if (projectId) parts.push(`projectId=${projectId}`);
  const block = `[WORKBENCH ${parts.join(" ")}]`;
  return {
    handoff: { run_id: run.id, job_id: jobId, project_id: projectId },
    reply_instructions:
      `End your reply with this line verbatim so the app can wire the ` +
      `Open in Satellite Workbench button: ${block}`,
  };
}

/** Resolve the project an AI-launched survey belongs to, BEFORE anything is
 *  queued, per the attach-first policy: Earth Observation jobs live
 *  inside projects. Explicit arguments win, then the project the chat
 *  session is anchored to, then the workspace's only active project.
 *  Anything ambiguous is refused so the assistant can ask the operator —
 *  a survey is never filed under a guessed project and never left unassigned. */
async function resolveLaunchProject(
  db: Db,
  opts: CallOpts,
  workspaceId: string,
  args: { project_id?: string; project_name?: string },
  sessionProjectId?: string | null,
): Promise<{ ok: true; id: string; name: string | null } | { ok: false; refusal: string }> {
  const base = `projects?select=id,name&${workspaceParam(workspaceId)}&archived_at=is.null`;
  type ProjectRow = { id: string; name: string | null };
  const rowsOf = (json: unknown): ProjectRow[] => Array.isArray(json) ? json as ProjectRow[] : [];
  const refusal = (error: string, message: string): string => JSON.stringify({ error, message });

  // 1. An explicit project id must exist, belong to this workspace and be active.
  if (args.project_id?.trim()) {
    const res = await db.supabaseFetch({
      ...opts,
      method: "GET",
      path: `${base}&id=eq.${encodeURIComponent(args.project_id.trim())}`,
    });
    if (!res.ok) return { ok: false, refusal: refusal("PROJECT_LOOKUP_FAILED", "Could not read the workspace's projects.") };
    const rows = rowsOf(res.json);
    if (rows.length === 0) {
      return {
        ok: false,
        refusal: refusal(
          "PROJECT_NOT_FOUND",
          "No active project with that id exists in this workspace. Ask the user which project the survey belongs to and relaunch with that project's id.",
        ),
      };
    }
    return { ok: true, id: rows[0].id, name: rows[0].name };
  }

  // 2. An explicit name resolves case-insensitively within the workspace.
  if (args.project_name?.trim()) {
    const name = args.project_name.trim().replace(/["%]/g, "").slice(0, 160);
    if (!name) return { ok: false, refusal: refusal("PROJECT_NOT_FOUND", "That project name could not be read. Ask the user which project the survey belongs to.") };
    const res = await db.supabaseFetch({
      ...opts,
      method: "GET",
      path: `${base}&name=ilike.${encodeURIComponent(`"${name}"`)}`,
    });
    if (!res.ok) return { ok: false, refusal: refusal("PROJECT_LOOKUP_FAILED", "Could not read the workspace's projects.") };
    const rows = rowsOf(res.json);
    if (rows.length === 0) {
      return {
        ok: false,
        refusal: refusal(
          "PROJECT_NOT_FOUND",
          `No active project named "${name}" exists in this workspace. Ask the user which project the survey belongs to, or offer the project names below, and relaunch with project_id.`,
        ),
      };
    }
    if (rows.length > 1) {
      return {
        ok: false,
        refusal: refusal(
          "PROJECT_AMBIGUOUS",
          `Several active projects are named "${name}". Ask the user which one, then relaunch with its project_id.`,
        ),
      };
    }
    return { ok: true, id: rows[0].id, name: rows[0].name };
  }

  // 3. The project the chat session is anchored to is a strong default — but a
  //    stale or foreign session id falls through rather than failing the launch.
  if (sessionProjectId?.trim()) {
    const res = await db.supabaseFetch({
      ...opts,
      method: "GET",
      path: `${base}&id=eq.${encodeURIComponent(sessionProjectId.trim())}`,
    });
    const rows = rowsOf(res.json);
    if (res.ok && rows.length === 1) return { ok: true, id: rows[0].id, name: rows[0].name };
  }

  // 4. No signal at all: a single-project workspace is unambiguous, anything
  //    else is the operator's call.
  const res = await db.supabaseFetch({
    ...opts,
    method: "GET",
    path: `${base}&order=created_at.asc&limit=50`,
  });
  if (!res.ok) return { ok: false, refusal: refusal("PROJECT_LOOKUP_FAILED", "Could not read the workspace's projects.") };
  const rows = rowsOf(res.json);
  if (rows.length === 1) return { ok: true, id: rows[0].id, name: rows[0].name };
  if (rows.length === 0) {
    return {
      ok: false,
      refusal: refusal(
        "NO_PROJECT",
        "This workspace has no projects yet, and Earth Observation jobs live inside projects. Ask the user for a project name — you can create one in the projects table — then relaunch the survey.",
      ),
    };
  }
  const names = rows.slice(0, 10).map((row) => row.name || row.id.slice(0, 8));
  return {
    ok: false,
    refusal: refusal(
      "PROJECT_REQUIRED",
      `Which project should this survey be filed under? Active projects: ${names.join(", ")}` +
        (rows.length > 10 ? ", …" : "") +
        ". Ask the user to choose one, then relaunch with project_id set.",
    ),
  };
}

/**
 * 2. Launch an Earth Observation survey:
 *    - Validates user confirmation
 *    - Re-checks active survey lock
 *    - Resolves the owning project (attach-first: never unassigned, never guessed)
 *    - Measures the ground the run will analyse
 *    - Inserts row into survey_runs table
 *
 * Nothing is charged: surveying is free.
 */
export async function launchSatelliteSurvey(
  db: Db,
  opts: CallOpts,
  userId: string | undefined,
  args: {
    category: string;
    latitude: number;
    longitude: number;
    half_deg?: number;
    client_name?: string;
    notes?: string;
    address?: string;
    project_id?: string;
    project_name?: string;
    confirmed: boolean;
  },
  sessionProjectId?: string | null,
): Promise<string> {
  const owner = scopeWrite(opts.workspaceId);
  if (!owner.ok) return JSON.stringify({ error: owner.error });

  // 1. Explicit confirmation guard
  if (!args.confirmed) {
    return JSON.stringify({
      status: "pending_confirmation",
      message:
        "Satellite surveys require explicit user confirmation that the specification — type, target and extent — is the survey you want. They are free to run.",
    });
  }

  // 2. Validate single category
  const rawCat = (args.category || "").trim().toLowerCase();
  if (!EO_CATEGORIES.includes(rawCat as EoCategory)) {
    return JSON.stringify({
      error: "INVALID_CATEGORY",
      message: "Please specify exactly ONE survey category: water, minerals, soil, or hazard.",
    });
  }
  const category = rawCat as EoCategory;
  const categoryLabel = EO_CATEGORY_LABELS[category];

  // 3. Active run concurrency lock
  const activeRun = await getActiveSurveyRun(db, opts);
  if (activeRun) {
    return JSON.stringify({
      error: "SURVEY_IN_PROGRESS",
      message: "Another survey is already running for this workspace. Only one survey can run at a time.",
      active_run_id: activeRun.id,
    });
  }

  const lat = Number(args.latitude);
  const lon = Number(args.longitude);
  const halfDeg = Math.min(
    Math.max(Number(args.half_deg) || DEFAULT_HALF_DEG, 0.01),
    0.5,
  );
  const clientName = (args.client_name || "Site Survey").trim().slice(0, 160);
  const runId = crypto.randomUUID();

  // 3.5. File the survey under a project before anything is queued. A refusal
  //      here leaves nothing behind: the assistant asks the operator and relaunches.
  const project = await resolveLaunchProject(db, opts, owner.workspaceId, args, sessionProjectId);
  if (!project.ok) return project.refusal;
  const projectId = project.id;

  // 4. Measure the ground this run will analyse
  const area = await measureAreaKm2(db, opts, halfDeg, lat);
  const surfaceAreaKm2 = area.surfaceAreaKm2;
  const locationNote = (args.notes || args.address || "").trim() || null;

  // 5. Create the job this survey belongs to, mirroring the workbench's "new job"
  //    flow. The specification travels in description as JSON so opening the job
  //    restores the category, point and extent it was launched for. Without it the
  //    run is orphaned: it processes, but never appears under the workspace's jobs
  //    and cannot be opened in the workbench.
  const jobId = crypto.randomUUID();
  const jobRes = await db.supabaseFetch({
    ...opts,
    method: "POST",
    path: "jobs",
    body: {
      id: jobId,
      workspace_id: owner.workspaceId,
      project_id: projectId,
      title: clientName,
      description: JSON.stringify({ category, latitude: lat, longitude: lon, halfDeg }),
      job_type: categoryLabel,
      location: locationNote,
      status: "planned",
      created_by: userId || null,
    },
  });

  if (!jobRes.ok) {
    return JSON.stringify({
      error: "JOB_INSERT_FAILED",
      message: "Could not create the survey job. Nothing was queued.",
    });
  }

  // 6. Insert the queued run, linked to the job and to the resolved project.
  //    Both links are what let the workbench open the run with full context.
  const insertRes = await db.supabaseFetch({
    ...opts,
    method: "POST",
    path: "survey_runs",
    body: {
      id: runId,
      workspace_id: owner.workspaceId,
      created_by: userId || null,
      job_id: jobId,
      project_id: projectId,
      status: "queued",
      stage: "Queued for a survey worker",
      latitude: lat,
      longitude: lon,
      half_deg: halfDeg,
      categories: [category],
      client_name: clientName,
      address: locationNote,
      estimated_minutes: 4,
      surface_area_km2: surfaceAreaKm2,
    },
  });

  if (!insertRes.ok) {
    // Remove the job just created so a failed queue leaves no orphan behind.
    await db.supabaseFetch({
      ...opts,
      method: "PATCH",
      path: `jobs?id=eq.${jobId}&${workspaceParam(owner.workspaceId)}`,
      body: { _deleted: true },
    });
    return JSON.stringify({
      error: "QUEUE_INSERT_FAILED",
      message: "Could not queue the survey job. Nothing was queued.",
    });
  }

  return JSON.stringify({
    success: true,
    run_id: runId,
    job_id: jobId,
    job_title: clientName,
    project_id: projectId,
    project_name: project.name,
    category,
    category_label: categoryLabel,
    latitude: lat,
    longitude: lon,
    surface_area_km2: surfaceAreaKm2,
    cost: "free",
    status: "queued",
    stage: "Queued for a survey worker",
    estimated_minutes: 4,
    message: `🛰️ ${categoryLabel} survey launched, free of charge. Filed under project "${project.name ?? projectId}" as job "${clientName}"; the worker is processing satellite rasters.`,
    ...workbenchHandoff({ id: runId, job_id: jobId, project_id: projectId }),
  });
}

/**
 * 3. Check status or get results for a satellite survey run:
 *    - Reads run progress and status
 *    - If succeeded, returns top targets and deliverables
 */
export async function getSatelliteSurveyStatus(
  db: Db,
  opts: CallOpts,
  args: { run_id?: string },
): Promise<string> {
  const owner = scopeWrite(opts.workspaceId);
  if (!owner.ok) return JSON.stringify({ error: owner.error });

  const runId = args.run_id?.trim();
  const filter = runId
    ? `id=eq.${encodeURIComponent(runId)}`
    : `status=in.(queued,acquiring,surveying,publishing,succeeded,failed)`;

  const runRes = await db.supabaseFetch({
    ...opts,
    method: "GET",
    path: `survey_runs?select=id,job_id,project_id,status,stage,progress,categories,client_name,latitude,longitude,surface_area_km2,result,error_message,created_at,completed_at&${workspaceParam(
      owner.workspaceId,
    )}&${filter}&order=created_at.desc&limit=1`,
  });

  if (!runRes.ok || !Array.isArray(runRes.json) || runRes.json.length === 0) {
    return JSON.stringify({
      found: false,
      message: runId
        ? `No survey run found with id ${runId}.`
        : "No recent satellite survey found for this workspace.",
    });
  }

  const run = runRes.json[0] as {
    id: string;
    job_id: string | null;
    project_id: string | null;
    status: string;
    stage: string | null;
    progress: number;
    categories: string[];
    client_name: string;
    latitude: number;
    longitude: number;
    surface_area_km2: number | null;
    result: Record<string, unknown> | null;
    error_message: string | null;
    created_at: string;
    completed_at: string | null;
  };

  const category = (run.categories?.[0] as EoCategory) || "water";
  const categoryLabel = EO_CATEGORY_LABELS[category] || category;
  const handoff = workbenchHandoff(run);

  if (run.status === "succeeded") {
    // Read top ranked targets
    const targetsRes = await db.supabaseFetch({
      ...opts,
      method: "GET",
      path: `survey_targets?select=category,rank,latitude,longitude,score,distance_km,readout&run_id=eq.${run.id}&order=rank.asc&limit=5`,
    });

    const targets = Array.isArray(targetsRes.json) ? targetsRes.json : [];

    return JSON.stringify({
      found: true,
      id: run.id,
      job_id: run.job_id,
      project_id: run.project_id,
      category,
      category_label: categoryLabel,
      status: "succeeded",
      progress: 100,
      client_name: run.client_name,
      latitude: run.latitude,
      longitude: run.longitude,
      surface_area_km2: run.surface_area_km2,
      completed_at: run.completed_at,
      targets,
      executive_summary: run.result?.executive_summary || null,
      message: `Survey complete for ${categoryLabel}. Top targets are available.`,
      ...handoff,
    });
  }

  if (run.status === "failed") {
    return JSON.stringify({
      found: true,
      id: run.id,
      job_id: run.job_id,
      project_id: run.project_id,
      category,
      category_label: categoryLabel,
      status: "failed",
      error_message: run.error_message || "The survey worker encountered an unrecoverable error.",
      ...handoff,
    });
  }

  // Active in progress
  return JSON.stringify({
    found: true,
    id: run.id,
    job_id: run.job_id,
    project_id: run.project_id,
    category,
    category_label: categoryLabel,
    status: run.status,
    stage: run.stage || "Processing satellite layers",
    progress: run.progress,
    created_at: run.created_at,
    message: `Survey is actively ${run.status} (${run.progress}% complete: ${run.stage || "processing"}).`,
    ...handoff,
  });
}

/** Read one number out of the engine's score block; PostgREST may render
 *  numeric columns as strings, and a missing key is a null, never a zero. */
function scoreNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 4. Read the full published dossier of a survey run — the findings the
 *    workbench renders: scores, mineral systems with their map share,
 *    depth-to-water, provenance, ranked targets and published files.
 *
 *    The status tool carries progress and a headline only; this is the read
 *    the assistant answers "what did the survey find" from. Every key is read
 *    defensively because the result blob is the engine's own document: an
 *    older run costs one missing field, not a failed answer.
 */
export async function getSatelliteSurveyResult(
  db: Db,
  opts: CallOpts,
  args: { run_id?: string },
): Promise<string> {
  const owner = scopeWrite(opts.workspaceId);
  if (!owner.ok) return JSON.stringify({ error: owner.error });

  const runId = args.run_id?.trim();
  const filter = runId ? `id=eq.${encodeURIComponent(runId)}&` : "";

  const runRes = await db.supabaseFetch({
    ...opts,
    method: "GET",
    path: `survey_runs?select=id,job_id,project_id,status,stage,progress,categories,client_name,latitude,longitude,half_deg,surface_area_km2,result,error_message,created_at,completed_at&${workspaceParam(
      owner.workspaceId,
    )}&${filter}order=created_at.desc&limit=1`,
  });

  if (!runRes.ok || !Array.isArray(runRes.json) || runRes.json.length === 0) {
    return JSON.stringify({
      found: false,
      message: runId
        ? `No survey run found with id ${runId} in this workspace.`
        : "No satellite survey found for this workspace.",
    });
  }

  const run = runRes.json[0] as {
    id: string;
    job_id: string | null;
    project_id: string | null;
    status: string;
    stage: string | null;
    progress: number;
    categories: string[];
    client_name: string;
    latitude: number;
    longitude: number;
    half_deg: number;
    surface_area_km2: number | null;
    result: Record<string, unknown> | null;
    error_message: string | null;
    created_at: string;
    completed_at: string | null;
  };

  const category = (run.categories?.[0] as EoCategory) || "water";
  const categoryLabel = EO_CATEGORY_LABELS[category] || category;
  const header = {
    found: true,
    id: run.id,
    job_id: run.job_id,
    project_id: run.project_id,
    category,
    category_label: categoryLabel,
    client_name: run.client_name,
    latitude: run.latitude,
    longitude: run.longitude,
    half_deg: run.half_deg,
    surface_area_km2: run.surface_area_km2,
    cost: "free",
    created_at: run.created_at,
    completed_at: run.completed_at,
    ...workbenchHandoff(run),
  };

  if (run.status === "failed") {
    return JSON.stringify({
      ...header,
      status: "failed",
      error_message: run.error_message || "The survey worker encountered an unrecoverable error.",
    });
  }

  if (run.status !== "succeeded") {
    return JSON.stringify({
      ...header,
      status: run.status,
      stage: run.stage,
      progress: run.progress,
      message: `Results are not published yet — the run is ${run.status} (${run.progress}%). Poll get_satellite_survey_status and read the dossier once it succeeds.`,
    });
  }

  const result = recordOf(run.result);
  const scoresRaw = recordOf(result.scores);
  const categories = recordOf(result.categories);

  // Same keys the web reader uses (parseSurveyResult): hazard is scored the
  // other way round, so the safety score is the one a reader acts on.
  const scoreOf = (key: string, valueKey: string, classKey: string) => {
    const entry = recordOf(scoresRaw[key]);
    const score = scoreNumber(entry[valueKey]);
    if (score === null) return null;
    return { score, class: textOrNull(entry[classKey]) };
  };
  const scores: Record<string, { score: number; class: string | null }> = {};
  const groundwater = scoreOf("groundwater", "cell_score", "cell_class");
  const minerals = scoreOf("minerals", "cell_score", "cell_class");
  const soilLand = scoreOf("soil_land", "cell_score", "cell_class");
  const hazardSafety = scoreOf("hazard_safety", "safety_score", "hazard_class");
  if (groundwater) scores.groundwater = groundwater;
  if (minerals) scores.minerals = minerals;
  if (soilLand) scores.soil_land = soilLand;
  if (hazardSafety) scores.hazard_safety = hazardSafety;

  const assessment = recordOf(recordOf(categories.water).target_assessment);
  const waterDepth =
    Object.keys(assessment).length > 0
      ? {
          depth_to_water_wet_m: scoreNumber(assessment.depth_to_water_wet_m),
          depth_to_water_dry_m: scoreNumber(assessment.depth_to_water_dry_m),
          borehole_read: textOrNull(assessment.borehole_read),
        }
      : null;

  const mineralBlock = recordOf(categories.minerals);
  const areaByKey = new Map<string, Record<string, unknown>>();
  for (const entry of Array.isArray(mineralBlock.commodity_area_distribution)
    ? mineralBlock.commodity_area_distribution
    : []) {
    const row = recordOf(entry);
    const key = textOrNull(row.key);
    if (key) areaByKey.set(key, row);
  }
  const commodities = (
    Array.isArray(mineralBlock.mineral_commodities) ? mineralBlock.mineral_commodities : []
  )
    .slice(0, 12)
    .map((entry) => {
      const item = recordOf(entry);
      const owned = areaByKey.get(textOrNull(item.key) ?? "");
      return {
        name: textOrNull(item.name),
        group: textOrNull(item.group),
        indicated: item.indicated === true,
        confidence: textOrNull(item.confidence),
        area_band: textOrNull(item.area_band),
        area_top_decile: scoreNumber(item.area_top_decile),
        target_score: scoreNumber(item.target_score),
        map_area_km2: scoreNumber(owned?.area_km2),
        map_share_pct: scoreNumber(owned?.share_pct),
      };
    })
    .filter((item) => item.name !== null);

  const unscreenable = (
    Array.isArray(mineralBlock.unscreenable_commodities)
      ? mineralBlock.unscreenable_commodities
      : []
  )
    .slice(0, 6)
    .map((entry) => {
      const item = recordOf(entry);
      return {
        name: textOrNull(item.name),
        reason: textOrNull(item.reason),
        needs: textOrNull(item.needs),
      };
    })
    .filter((item) => item.name !== null);

  const sourcesRaw = recordOf(result.data_sources);
  const layers: Record<string, string> = {};
  for (const [layer, value] of Object.entries(recordOf(sourcesRaw.selectable))) {
    const entry = recordOf(value);
    layers[layer] =
      textOrNull(entry.label) ?? textOrNull(entry.coverage) ?? textOrNull(value) ?? layer;
  }
  const fixed: Record<string, string> = {};
  for (const [layer, value] of Object.entries(recordOf(sourcesRaw.fixed))) {
    const text = textOrNull(value);
    if (text) fixed[layer] = text;
  }

  const targetBlock = recordOf(result.target);

  const [targetsRes, filesRes] = await Promise.all([
    db.supabaseFetch({
      ...opts,
      method: "GET",
      path: `survey_targets?select=category,rank,latitude,longitude,score,distance_km,readout&run_id=eq.${run.id}&order=rank.asc&limit=10`,
    }),
    db.supabaseFetch({
      ...opts,
      method: "GET",
      path: `survey_deliverables?select=kind,content_type&run_id=eq.${run.id}&order=kind.asc`,
    }),
  ]);

  const targets = (Array.isArray(targetsRes.json) ? targetsRes.json : []).map(
    (entry) => {
      const row = recordOf(entry);
      const readout = textOrNull(row.readout);
      return {
        category: row.category,
        rank: row.rank,
        latitude: row.latitude,
        longitude: row.longitude,
        score: scoreNumber(row.score),
        distance_km: scoreNumber(row.distance_km),
        readout: readout ? readout.slice(0, 240) : null,
      };
    },
  );

  const files = (Array.isArray(filesRes.json) ? filesRes.json : [])
    .map((entry) => textOrNull(recordOf(entry).kind))
    .filter((kind): kind is string => kind !== null);

  const summary = textOrNull(result.executive_summary);

  return JSON.stringify({
    ...header,
    status: "succeeded",
    executive_summary: summary ? summary.slice(0, 1500) : null,
    claim_ceiling: textOrNull(result.claim_ceiling),
    score_basis: textOrNull(result.score_basis),
    scores,
    water_depth: waterDepth,
    mineral_commodities: commodities,
    unscreenable_commodities: unscreenable,
    target_grid:
      Object.keys(targetBlock).length > 0
        ? {
            cell_m: scoreNumber(targetBlock.cell_m),
            utm_zone: textOrNull(targetBlock.utm_zone),
            crs: textOrNull(targetBlock.crs),
          }
        : null,
    data_sources: { layers, fixed },
    targets,
    published_files: files,
    message: `Dossier for ${categoryLabel}. Files are downloadable from the Satellite Workbench; scores rank investigation priority inside this survey area only.`,
  });
}


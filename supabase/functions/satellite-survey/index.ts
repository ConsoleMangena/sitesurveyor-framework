// Satellite surveying, started from inside the platform.
//
// This function is the only way a survey begins. It does things the browser cannot be
// trusted to do for itself: it proves the caller belongs to the workspace, it files the
// run under the job's project, and it validates the request against what the engine can
// actually answer for. Surveying is free, so no credits are checked, charged or
// refunded anywhere in this path. Everything after that is ordinary row reads -- the
// worker publishes into `survey_runs`, `survey_targets` and `survey_deliverables`, and
// members read those tables under RLS directly, so this function is not a proxy the UI
// has to poll through.
//
// There is deliberately no engine URL here, and none in the browser. The worker is a
// consumer of the database, not a service anyone calls, which is why no origin has to be
// allowlisted and nothing about a survey is reachable without a signed-in user.

import {
  adminClient,
  corsHeaders,
  getCaller,
  json,
} from "../_shared/supabase.ts";

const CATEGORY_IDS = ["water", "minerals", "soil", "hazard"] as const;

// Coverage envelope. Inside the Digital Earth Africa box the calibrated
// coverages serve the AOI; outside it the engine falls back to Sentinel-2 /
// Copernicus DEM via STAC. The remaining hard limits are the ones no
// provider can answer: UTM is not valid beyond ~80 degrees latitude, and a
// hand-edited request must not queue a job that is certain to fail.
const COVERAGE_LON: [number, number] = [-180.0, 180.0];
const COVERAGE_LAT: [number, number] = [-80.0, 80.0];

/** Exclusion constraints per category (mirror of the engine's registry). */
const CONSTRAINT_IDS: Record<string, readonly string[]> = {
  water: ["open_water", "wetland", "very_steep", "builtup"],
  minerals: ["open_water", "builtup"],
  soil: ["open_water", "wetland", "builtup"],
  hazard: ["open_water", "floodway", "very_steep"],
};

const MAX_HALF_DEG = 0.5;

interface StartInput {
  workspaceId: string;
  projectId?: string | null;
  jobId: string;
  latitude: number;
  longitude: number;
  halfDeg: number;
  categories: string[];
  clientName: string;
  address: string;
  dataSources: Record<string, string>;
  composite: Record<string, unknown>;
  /** Caller-tuned overlay weights; {} = engine defaults. Layer names are
   *  validated by the worker against its registry before scoring. */
  weights: Record<string, Record<string, number>>;
  /** Hard exclusion constraints per category; {} = none. */
  constraints: Record<string, string[]>;
  /** Optional WGS84 AOI ring [[lon, lat], ...]; null = square AOI. */
  aoiPolygon: Array<[number, number]> | null;
  /** Sandbox session snapshot from promote-to-project; null for form runs. */
  sandboxSession: Record<string, unknown> | null;
  /** Queue priority: higher claims first, ties stay FIFO. -100..100, 0 = normal. */
  priority: number;
  /** Runs queued together in one multi-AOI batch share this id. */
  batchId?: string | null;
  /** How the run repeats: none, weekly or monthly. */
  recurrence?: "none" | "weekly" | "monthly";
}

const RECURRENCES = ["none", "weekly", "monthly"] as const;

// Geodetic overlay sources the form can attach (SWOT, GRACE-FO, ICESat-2, Copernicus
// DEM 12 m). They are free public data, like the survey itself — but the id list is
// validated here so a hand-edited request cannot smuggle an unknown source into a run.
const GEODETIC_OVERLAY_IDS = ["swot", "grace-fo", "goco06s", "icesat2", "cop-dem-12"] as const;

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** Every problem with one request, in one pass.
 *
 * Returning the first failure only would make a user fix a latitude, resubmit, and then
 * discover the category list was empty. A queued survey is a worker's time, so the form
 * should be able to fail completely before it fails.
 */
export function validate(rawBody: unknown): { input?: StartInput; problems: string[] } {
  const problems: string[] = [];
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { problems: ["The survey request must be an object."] };
  }
  const body = rawBody as Record<string, unknown>;
  const { workspaceId, projectId, jobId, latitude, longitude, halfDeg, categories } = body;

  if (!isUuid(workspaceId)) problems.push("A valid workspace is required.");
  if (!isUuid(jobId)) problems.push("A valid job is required.");

  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    problems.push("Latitude must be a number between -90 and 90.");
  } else if (lat < COVERAGE_LAT[0] || lat > COVERAGE_LAT[1]) {
    problems.push(
      `Latitude ${lat} is outside the satellite coverage available here (${COVERAGE_LAT[0]} to ${COVERAGE_LAT[1]}).`,
    );
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    problems.push("Longitude must be a number between -180 and 180.");
  } else if (lon < COVERAGE_LON[0] || lon > COVERAGE_LON[1]) {
    problems.push(
      `Longitude ${lon} is outside the satellite coverage available here (${COVERAGE_LON[0]} to ${COVERAGE_LON[1]}).`,
    );
  }

  const size = Number(halfDeg);
  if (!Number.isFinite(size) || size <= 0 || size > MAX_HALF_DEG) {
    problems.push(`The study area must be between 0 and ${MAX_HALF_DEG} degrees each way.`);
  }

  const chosen = Array.isArray(categories) ? categories.map(String) : [];
  const unknown = chosen.filter((c) => !(CATEGORY_IDS as readonly string[]).includes(c));
  if (!chosen.length) problems.push("Choose at least one survey category.");
  if (unknown.length) problems.push(`Unknown survey category: ${unknown.join(", ")}.`);

  const clientName = typeof body.clientName === "string" ? body.clientName.trim() : "";
  const address = typeof body.address === "string" ? body.address.trim() : "";
  if (clientName.length > 160) problems.push("The client or project name must be under 160 characters.");
  if (address.length > 500) problems.push("The location note must be under 500 characters.");
  if (projectId !== null && projectId !== undefined && !isUuid(projectId)) {
    problems.push("The linked project must be a valid project.");
  }

  const priority = Number(body.priority ?? 0);
  if (!Number.isInteger(priority) || priority < -100 || priority > 100) {
    problems.push("Priority must be an integer between -100 and 100.");
  }

  // Geodetic overlays travel inside dataSources.geodetic as a comma-separated id list.
  const dataSourcesRaw =
    typeof body.dataSources === "object" && body.dataSources !== null
      ? (body.dataSources as Record<string, unknown>)
      : {};
  const geodeticRaw = dataSourcesRaw.geodetic;
  if (typeof geodeticRaw === "string" && geodeticRaw.trim() !== "") {
    const ids = geodeticRaw.split(",").map((part) => part.trim()).filter(Boolean);
    const unknownOverlays = ids.filter(
      (id) => !(GEODETIC_OVERLAY_IDS as readonly string[]).includes(id),
    );
    if (unknownOverlays.length) {
      problems.push(`Unknown geodetic overlay: ${unknownOverlays.join(", ")}.`);
    }
  } else if (geodeticRaw !== undefined && geodeticRaw !== null && typeof geodeticRaw !== "string") {
    problems.push("The geodetic overlay list must be a comma-separated string.");
  }

  const batchId = body.batchId;
  if (batchId !== null && batchId !== undefined && !isUuid(batchId)) {
    problems.push("The batch id must be a valid id.");
  }
  const recurrence = typeof body.recurrence === "string" ? body.recurrence : "none";
  if (!(RECURRENCES as readonly string[]).includes(recurrence)) {
    problems.push("Recurrence must be one of: none, weekly, monthly.");
  }

  // Caller-tuned weights (sandbox weight lab / presets). Shape-checked here;
  // layer-name validation is the worker's registry job.
  const weights: Record<string, Record<string, number>> = {};
  if (body.weights !== undefined && body.weights !== null) {
    if (typeof body.weights !== "object" || Array.isArray(body.weights)) {
      problems.push("Weights must be an object of category to layer weights.");
    } else {
      for (const [category, layers] of Object.entries(body.weights as Record<string, unknown>)) {
        if (!(CATEGORY_IDS as readonly string[]).includes(category)) {
          problems.push(`Unknown weight category: ${category}.`);
          continue;
        }
        if (!layers || typeof layers !== "object" || Array.isArray(layers)) {
          problems.push(`Weights for ${category} must be an object of layer to number.`);
          continue;
        }
        const parsed: Record<string, number> = {};
        let sum = 0;
        for (const [layer, value] of Object.entries(layers as Record<string, unknown>)) {
          const number = Number(value);
          if (!Number.isFinite(number) || number < 0 || number > 1) {
            problems.push(`Weight ${category}.${layer} must be a number between 0 and 1.`);
            continue;
          }
          parsed[layer] = number;
          sum += number;
        }
        if (Object.keys(parsed).length && sum <= 0) {
          problems.push(`Weights for ${category} must sum to more than zero.`);
        }
        weights[category] = parsed;
      }
    }
  }

  // Hard exclusion constraints, validated against the known ids per category.
  const constraints: Record<string, string[]> = {};
  if (body.constraints !== undefined && body.constraints !== null) {
    if (typeof body.constraints !== "object" || Array.isArray(body.constraints)) {
      problems.push("Constraints must be an object of category to constraint names.");
    } else {
      for (const [category, names] of Object.entries(body.constraints as Record<string, unknown>)) {
        const known = CONSTRAINT_IDS[category];
        if (!known) {
          problems.push(`Unknown constraint category: ${category}.`);
          continue;
        }
        if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) {
          problems.push(`Constraints for ${category} must be a list of names.`);
          continue;
        }
        const unknownNames = names.filter((n) => !known.includes(n as string));
        if (unknownNames.length) {
          problems.push(`Unknown ${category} constraint: ${unknownNames.join(", ")}.`);
          continue;
        }
        constraints[category] = [...new Set(names as string[])];
      }
    }
  }

  // Optional polygon AOI: a WGS84 ring of [lon, lat] corners.
  let aoiPolygon: Array<[number, number]> | null = null;
  if (body.aoiPolygon !== undefined && body.aoiPolygon !== null) {
    const ring = body.aoiPolygon;
    const valid = Array.isArray(ring) && ring.length >= 3 && ring.every((pt) =>
      Array.isArray(pt) && pt.length === 2 &&
      Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])) &&
      Math.abs(Number(pt[0])) <= 180 && Math.abs(Number(pt[1])) <= 90
    );
    if (!valid) {
      problems.push("The AOI polygon must be at least 3 [lon, lat] corners within lon/lat ranges.");
    } else {
      aoiPolygon = (ring as unknown[][]).map((pt) => [Number(pt[0]), Number(pt[1])] as [number, number]);
    }
  }

  // Sandbox session snapshot (promote-to-project): a plain object, size-capped
  // so a run row cannot become a file store for embedded vector payloads.
  let sandboxSession: Record<string, unknown> | null = null;
  if (body.sandboxSession !== undefined && body.sandboxSession !== null) {
    const raw = body.sandboxSession;
    if (typeof raw !== "object" || Array.isArray(raw)) {
      problems.push("The sandbox session must be an object.");
    } else if (JSON.stringify(raw).length > 1_000_000) {
      problems.push("The sandbox session is too large (over 1 MB).");
    } else {
      sandboxSession = raw as Record<string, unknown>;
    }
  }

  if (problems.length) return { problems };

  return {
    problems,
    input: {
      workspaceId: (workspaceId as string).toLowerCase(),
      projectId: isUuid(projectId) ? projectId.toLowerCase() : null,
      jobId: (jobId as string).toLowerCase(),
      latitude: lat,
      longitude: lon,
      halfDeg: size,
      categories: chosen,
      // A survey is published with a name on it. "Unnamed site" is the honest fallback;
      // the engine's own default is a real person's property, which must not be inherited.
      clientName: clientName || "Unnamed site",
      address,
      dataSources: typeof body.dataSources === "object" && body.dataSources !== null
        ? body.dataSources as Record<string, string>
        : {},
      composite: typeof body.composite === "object" && body.composite !== null
        ? body.composite as Record<string, unknown>
        : {},
      priority,
      batchId: isUuid(batchId) ? batchId.toLowerCase() : null,
      recurrence: recurrence as "none" | "weekly" | "monthly",
      weights,
      constraints,
      aoiPolygon,
      sandboxSession,
    },
  };
}

/** How long this run will take, as the engine's own arithmetic.
 *
 * One category is roughly four minutes and each additional one about three more, because
 * every category re-reads the coverages already downloaded for the first. It is an
 * estimate shown to a person who is waiting, so it is stated as such and recomputed from
 * what was actually asked for rather than fixed.
 */
function estimatedMinutes(categories: string[]): number {
  return 4 + 3 * Math.max(0, categories.length - 1);
}

async function getMembership(
  admin: ReturnType<typeof adminClient>,
  workspaceId: string,
  userId: string,
) {
  const { data, error } = await admin
    .from("workspace_members")
    .select("user_id, role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * How much ground the survey covers.
 *
 * Measured by the platform with the same box the engine labels its own extents with,
 * so the row carries the area the worker is about to read. A measurement that cannot
 * be read leaves the column empty rather than failing the survey: the area is a fact
 * about the run, not a condition of running it. Nothing is charged for any of this.
 */
async function measureSurveyKm2(
  admin: ReturnType<typeof adminClient>,
  halfDeg: number,
  latitude: number,
): Promise<number | null> {
  const { data, error } = await admin.rpc("survey_surface_area_km2", {
    p_half_deg: halfDeg,
    p_latitude: latitude,
  });
  if (error) {
    console.error("survey surface area unavailable", error.message);
    return null;
  }
  const area = Number(data);
  return Number.isFinite(area) && area > 0 ? area : null;
}

export async function start(
  req: Request,
  dependencies = { getCaller, adminClient },
): Promise<Response> {
  const caller = await dependencies.getCaller(req);
  if (!caller) return json({ error: "Sign in to run a satellite survey." }, 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return json({ error: "The survey request could not be read." }, 400);
  }

  const checked = validate(body);
  if (!checked.input) return json({ error: checked.problems.join(" "), problems: checked.problems }, 400);
  const input = checked.input;

  const admin = dependencies.adminClient();
  const membership = await getMembership(admin, input.workspaceId, caller.id).catch(() => null);
  if (!membership) {
    return json({ error: "Only an active member of this workspace can run a satellite survey." }, 403);
  }

  // Service-role inserts bypass RLS: prove the entire linkage before charging.
  const { data: job, error: jobError } = await admin
    .from("jobs")
    .select("id, project_id")
    .eq("id", input.jobId)
    .eq("workspace_id", input.workspaceId)
    .eq("_deleted", false)
    .is("archived_at", null)
    .maybeSingle();
  if (jobError) throw jobError;
  if (!job) {
    return json({ error: "Choose an available job in this workspace." }, 400);
  }

  const projectId: string | null = job.project_id ?? null;
  if (input.projectId !== null && input.projectId !== undefined && input.projectId !== projectId) {
    return json({ error: "The linked project does not match this job's project." }, 400);
  }
  if (projectId !== null) {
    const { data: project, error: projectError } = await admin
      .from("projects")
      .select("id")
      .eq("id", projectId)
      .eq("workspace_id", input.workspaceId)
      .eq("_deleted", false)
      .is("archived_at", null)
      .maybeSingle();
    if (projectError) throw projectError;
    if (!project) {
      return json({ error: "The job's linked project is not available in this workspace." }, 400);
    }
  }

  const runId = crypto.randomUUID();
  // What the survey covers travels with the run: the ground analysed is a fact about
  // the survey, not about the moment it was queued.
  const surfaceAreaKm2 = await measureSurveyKm2(admin, input.halfDeg, input.latitude);

  const { data, error } = await admin
    .from("survey_runs")
    .insert({
      id: runId,
      workspace_id: input.workspaceId,
      created_by: caller.id,
      project_id: projectId,
      job_id: input.jobId,
      status: "queued",
      stage: "Queued for a survey worker",
      latitude: input.latitude,
      longitude: input.longitude,
      half_deg: input.halfDeg,
      categories: input.categories,
      client_name: input.clientName,
      address: input.address || null,
      data_sources: input.dataSources,
      composite: input.composite,
      weights: input.weights,
      constraints: input.constraints,
      aoi_polygon: input.aoiPolygon,
      sandbox_session: input.sandboxSession,
      estimated_minutes: estimatedMinutes(input.categories),
      priority: input.priority,
      surface_area_km2: surfaceAreaKm2,
      batch_id: input.batchId ?? null,
      recurrence: input.recurrence ?? "none",
      logs: ["Queued from the Earth Observation workbench", "Free survey — no credits charged"],
    })
    .select("*")
    .single();

  if (error) {
    console.error("survey insert failed", error.message);
    return json(
      { error: "This workspace cannot queue surveys yet: push the survey migrations (npm run db:push)." },
      503,
    );
  }

  return json({ run: data });
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Only POST is supported." }, 405);
  }

  try {
    return await start(req);
  } catch (error) {
    // Never a stack trace in the response: this runs with the service-role key.
    console.error("satellite-survey failed", error);
    return json({ error: "The survey could not be started. Try again in a moment." }, 500);
  }
});

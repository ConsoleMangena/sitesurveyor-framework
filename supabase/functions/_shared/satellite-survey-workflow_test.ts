/**
 * Tests for the Earth Observation result read the assistant answers from.
 *
 * The dossier tool runs with the service-role key, so the workspace predicate
 * has to be in the request itself, and the digest must carry the same keys the
 * web reader (parseSurveyResult) renders — scores, mineral systems with their
 * map share, depth-to-water, provenance and ranked targets.
 *
 * Run with: deno test supabase/functions/_shared/
 */

import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import {
  getSatelliteSurveyResult,
  launchSatelliteSurvey,
  quoteSatelliteSurvey,
} from "./satellite-survey-workflow.ts";
import type { CallOpts, Db } from "./workflows.ts";
import { executeTool } from "./ai-agent.ts";

const OWN_RUN = "11111111-1111-1111-1111-111111111111";
const RIVAL_RUN = "22222222-2222-2222-2222-222222222222";

type Row = Record<string, unknown>;
type Store = Record<string, Row[]>;

/** eq-aware PostgREST stub injected as the workflow `db` seam. */
function workflowDb(store: Store): { db: Db; paths: string[] } {
  const paths: string[] = [];
  const db: Db = {
    supabaseFetch(opts) {
      paths.push(opts.path);
      const [table, qs = ""] = opts.path.split("?");
      const params = new URLSearchParams(qs);
      let rows = store[table] ?? [];
      for (const key of params.keys()) {
        const value = params.get(key);
        if (!value?.startsWith("eq.")) continue;
        const operand = value.slice(3);
        rows = rows.filter((r) => String(r[key]) === operand);
      }
      return Promise.resolve({ ok: true, status: 200, json: rows, count: rows.length });
    },
  };
  return { db, paths };
}

const OPTS: CallOpts = { supabaseUrl: "http://test", serviceKey: "svc", workspaceId: "ws-1" };

const RESULT_BLOB: Row = {
  executive_summary: "Gold and iron systems screened across the claim.",
  claim_ceiling: "Scores rank investigation priority inside this survey area only.",
  score_basis: "Six coverages on a 30 m grid.",
  scores: {
    minerals: { cell_score: 78, cell_class: "High" },
    groundwater: { cell_score: 41, cell_class: "Moderate" },
    hazard_safety: { safety_score: 62, hazard_class: "Caution" },
  },
  target: { cell_m: 30, utm_zone: "36K", crs: "EPSG:32736" },
  categories: {
    minerals: {
      mineral_commodities: [
        {
          key: "GOLD",
          name: "Gold",
          group: "Precious",
          indicated: true,
          confidence: "Moderate",
          area_band: "Indicated",
          area_top_decile: 91,
          target_score: 78,
          symbol: "Au",
          color: "#e69f00",
        },
        {
          key: "IRON_ORE",
          name: "Iron ore",
          group: "Ferrous",
          indicated: false,
          confidence: "High",
          area_band: "Not indicated",
          area_top_decile: 44,
          target_score: 51,
        },
      ],
      commodity_area_distribution: [
        { key: "GOLD", area_km2: 12.4, share_pct: 38.5 },
        { key: "IRON_ORE", area_km2: 6.1, share_pct: 19.0 },
      ],
      unscreenable_commodities: [
        { name: "Diamonds", reason: "No orbital signature", needs: "Ground kimberlite sampling" },
      ],
    },
    water: {
      target_assessment: {
        depth_to_water_wet_m: 18,
        depth_to_water_dry_m: 34,
        borehole_read: "Drill to 40 m",
      },
    },
  },
  data_sources: {
    selectable: {
      optical: { coverage: "sentinel-2-l2a", label: "Sentinel-2 L2A", credit: "ESA" },
      dem: "copernicus-30",
    },
    fixed: { landcover: "ESA WorldCover" },
  },
};

function freshStore(): Store {
  return {
    survey_runs: [
      {
        id: OWN_RUN,
        workspace_id: "ws-1",
        status: "succeeded",
        stage: null,
        progress: 100,
        categories: ["minerals"],
        client_name: "Gweru South",
        latitude: -19.5,
        longitude: 29.8,
        half_deg: 0.06,
        surface_area_km2: 169,
        result: RESULT_BLOB,
        error_message: null,
        created_at: "2026-11-07T10:00:00Z",
        completed_at: "2026-11-07T10:04:00Z",
      },
      {
        id: RIVAL_RUN,
        workspace_id: "ws-2",
        status: "succeeded",
        categories: ["water"],
        client_name: "Rival claim",
        result: { executive_summary: "Rival findings" },
        created_at: "2026-11-08T10:00:00Z",
      },
    ],
    survey_targets: [
      {
        run_id: OWN_RUN,
        category: "minerals",
        rank: 1,
        latitude: -19.51,
        longitude: 29.84,
        score: 82,
        distance_km: 1.2,
        readout: "Shear-hosted quartz vein",
      },
      { run_id: RIVAL_RUN, category: "water", rank: 1, latitude: 0, longitude: 0 },
    ],
    survey_deliverables: [
      { run_id: OWN_RUN, kind: "minerals_kmz", content_type: "application/vnd.google-earth.kmz" },
      { run_id: OWN_RUN, kind: "minerals_map_tif", content_type: "image/tiff" },
      { run_id: RIVAL_RUN, kind: "water_kmz", content_type: "application/vnd.google-earth.kmz" },
    ],
  };
}

Deno.test("get_satellite_survey_result cannot read another workspace's run", async () => {
  const { db, paths } = workflowDb(freshStore());
  const result = JSON.parse(
    await getSatelliteSurveyResult(db, OPTS, { run_id: RIVAL_RUN }),
  ) as { found: boolean };
  assertEquals(result.found, false);
  assertStringIncludes(paths[0], "workspace_id=eq.ws-1");
  assertEquals(paths.length, 1, "a foreign run must not reach the child tables");
});

Deno.test("the dossier carries scores, mineral systems, water depth and targets", async () => {
  const { db, paths } = workflowDb(freshStore());
  const result = JSON.parse(
    await getSatelliteSurveyResult(db, OPTS, { run_id: OWN_RUN }),
  ) as {
    status: string;
    cost: string;
    surface_area_km2: number;
    claim_ceiling: string;
    scores: Record<string, { score: number; class: string }>;
    mineral_commodities: {
      name: string;
      indicated: boolean;
      map_area_km2: number;
      map_share_pct: number;
    }[];
    unscreenable_commodities: { name: string }[];
    water_depth: { depth_to_water_wet_m: number; borehole_read: string };
    target_grid: { cell_m: number; crs: string };
    data_sources: { layers: Record<string, string>; fixed: Record<string, string> };
    targets: { latitude: number; readout: string }[];
    published_files: string[];
  };

  assertEquals(result.status, "succeeded");
  assertEquals(result.cost, "free", "the dossier reports the run as free, not as credits spent");
  assertEquals(result.surface_area_km2, 169, "the dossier carries the ground the run covered");
  assertStringIncludes(result.claim_ceiling, "investigation priority");
  assertEquals(result.scores.minerals.score, 78);
  assertEquals(result.scores.hazard_safety.score, 62, "hazard reads the safety score");
  assertEquals(result.mineral_commodities[0].name, "Gold");
  assertEquals(result.mineral_commodities[0].indicated, true);
  assertEquals(result.mineral_commodities[0].map_share_pct, 38.5);
  assertEquals(result.mineral_commodities[1].map_area_km2, 6.1);
  assertEquals(result.unscreenable_commodities[0].name, "Diamonds");
  assertEquals(result.water_depth.depth_to_water_wet_m, 18);
  assertEquals(result.water_depth.borehole_read, "Drill to 40 m");
  assertEquals(result.target_grid.cell_m, 30);
  assertEquals(result.data_sources.layers.optical, "Sentinel-2 L2A");
  assertEquals(result.data_sources.layers.dem, "copernicus-30", "a bare string entry is its own label");
  assertEquals(result.data_sources.fixed.landcover, "ESA WorldCover");
  assertEquals(result.targets.length, 1, "only this run's targets");
  assertEquals(result.targets[0].latitude, -19.51);
  assertEquals(result.published_files, ["minerals_kmz", "minerals_map_tif"]);
  for (const path of paths) {
    assert(!path.includes(RIVAL_RUN), "no request may name the rival run");
  }
});

Deno.test("an in-flight run returns a progress pointer, not findings", async () => {
  const store = freshStore();
  store.survey_runs = [
    {
      id: OWN_RUN,
      workspace_id: "ws-1",
      status: "surveying",
      stage: "Scoring mineral systems",
      progress: 55,
      categories: ["minerals"],
      created_at: "2026-11-07T10:00:00Z",
    },
  ];
  const { db, paths } = workflowDb(store);
  const result = JSON.parse(await getSatelliteSurveyResult(db, OPTS, {})) as {
    status: string;
    progress: number;
    message: string;
    scores?: unknown;
  };
  assertEquals(result.status, "surveying");
  assertEquals(result.progress, 55);
  assertStringIncludes(result.message, "not published yet");
  assertEquals(result.scores, undefined);
  assertEquals(paths.length, 1, "no child reads before the run succeeds");
});

Deno.test("a failed run reports its error", async () => {
  const store = freshStore();
  store.survey_runs = [
    {
      id: OWN_RUN,
      workspace_id: "ws-1",
      status: "failed",
      categories: ["water"],
      error_message: "Coverage download timed out",
      created_at: "2026-11-07T10:00:00Z",
    },
  ];
  const { db } = workflowDb(store);
  const result = JSON.parse(await getSatelliteSurveyResult(db, OPTS, {})) as {
    status: string;
    error_message: string;
  };
  assertEquals(result.status, "failed");
  assertEquals(result.error_message, "Coverage download timed out");
});

Deno.test("a workspace-less read emits nothing", async () => {
  const { db, paths } = workflowDb(freshStore());
  const result = JSON.parse(
    await getSatelliteSurveyResult(db, { ...OPTS, workspaceId: undefined }, {}),
  ) as { error: string };
  assertStringIncludes(result.error, "no workspace");
  assertEquals(paths, []);
});

Deno.test("executeTool routes get_satellite_survey_result inside the workspace", async () => {
  const store = freshStore();
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    const u = new URL(url);
    const table = decodeURIComponent(u.pathname.slice("/rest/v1/".length));
    const params = new URLSearchParams(u.search);
    let rows = store[table] ?? [];
    for (const key of params.keys()) {
      const value = params.get(key);
      if (!value?.startsWith("eq.")) continue;
      rows = rows.filter((r) => String(r[key]) === value.slice(3));
    }
    return Promise.resolve(
      new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  try {
    const result = JSON.parse(
      await executeTool(
        "get_satellite_survey_result",
        JSON.stringify({ run_id: OWN_RUN }),
        {
          supabaseUrl: "http://test",
          serviceKey: "svc",
          workspaceId: "ws-1",
          schemas: new Map(),
        },
      ),
    ) as { found: boolean; status: string };
    assertEquals(result.found, true);
    assertEquals(result.status, "succeeded");
    assertStringIncludes(urls[0], "workspace_id=eq.ws-1");
  } finally {
    globalThis.fetch = original;
  }
});

// ── Launch: job creation + run linkage ─────────────────────────────────────
//
// The AI launch path used to queue an orphaned run: it charged credits and
// inserted survey_runs with no job, so the survey never appeared under the
// workspace's jobs and could not be opened in the workbench. These tests pin
// the job into existence and the run's job_id to it. Per the attach-first
// policy they also pin the project: the launch resolves a project BEFORE
// anything is measured or queued — explicit argument, then the session's
// project, then a single-project workspace — and refuses ambiguity instead of
// guessing or leaving the job unassigned. Surveying is free, so no credit is
// charged, refunded or read on any of these paths.

interface LaunchCall {
  method: string;
  path: string;
  body?: unknown;
}

/** Every request that would move or read AI credits. A free survey reaches
 *  none of them: the area measurement is the only RPC it may call. */
function creditTouches(calls: LaunchCall[]): string[] {
  return calls
    .map((call) => call.path)
    .filter((path) =>
      path.startsWith("workspace_ai_credit") ||
      (path.startsWith("rpc/") && path !== "rpc/survey_surface_area_km2")
    );
}

/** POST-aware stub: no run in flight, a measured surface area, and
 *  controllable measure/job/run outcomes so the failure paths can be
 *  exercised. The project fixture drives the attach-first resolution paths. */
function launchDb(
  opts: {
    failJobInsert?: boolean;
    failRunInsert?: boolean;
    failArea?: boolean;
    areaKm2?: number;
    projects?: Row[];
  } = {},
): { db: Db; calls: LaunchCall[] } {
  const calls: LaunchCall[] = [];
  const projects = opts.projects ?? [
    { id: "aaaaaaaa-0000-4000-8000-000000000001", name: "Gweru South Grid" },
  ];
  const db: Db = {
    supabaseFetch(o) {
      calls.push({ method: o.method, path: o.path, body: o.body });
      const [table] = o.path.split("?");
      if (o.method === "GET" && table === "survey_runs") {
        return Promise.resolve({ ok: true, status: 200, json: [], count: 0 });
      }
      if (o.method === "GET" && table === "projects") {
        const params = new URLSearchParams(o.path.split("?")[1] ?? "");
        const wantId = params.get("id")?.replace(/^eq\./, "");
        const namePattern = params.get("name")?.replace(/^ilike\./, "").replaceAll('"', "").toLowerCase();
        const rows = projects.filter((p) =>
          (!wantId || p.id === wantId) &&
          (!namePattern || String(p.name).toLowerCase() === namePattern)
        );
        return Promise.resolve({ ok: true, status: 200, json: rows, count: rows.length });
      }
      if (o.method === "POST" && table === "rpc/survey_surface_area_km2") {
        // The platform measures the ground the run will analyse. This is the
        // only RPC a free survey reaches.
        if (opts.failArea) {
          return Promise.resolve({ ok: false, status: 500, json: null, count: 0 });
        }
        return Promise.resolve({ ok: true, status: 200, json: opts.areaKm2 ?? 169, count: 1 });
      }
      if (o.method === "POST" && table === "jobs") {
        return Promise.resolve({ ok: !opts.failJobInsert, status: opts.failJobInsert ? 500 : 201, json: [], count: 0 });
      }
      if (o.method === "POST" && table === "survey_runs") {
        return Promise.resolve({ ok: !opts.failRunInsert, status: opts.failRunInsert ? 500 : 201, json: [], count: 0 });
      }
      return Promise.resolve({ ok: true, status: 200, json: [], count: 0 });
    },
  };
  return { db, calls };
}

const LAUNCH_ARGS = {
  category: "minerals",
  latitude: -19.5,
  longitude: 29.8,
  half_deg: 0.06,
  client_name: "Gweru South",
  notes: "Gold prospecting",
  confirmed: true,
};

const PROJECT = "aaaaaaaa-0000-4000-8000-000000000001";

Deno.test("launch creates a job and links the run to it and to the workspace's project", async () => {
  const { db, calls } = launchDb();
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS),
  ) as {
    success: boolean; job_id: string; run_id: string; cost: string;
    project_id: string; project_name: string; reply_instructions: string;
  };

  assertEquals(result.success, true);
  const jobCall = calls.find((c) => c.method === "POST" && c.path === "jobs");
  const runCall = calls.find((c) => c.method === "POST" && c.path === "survey_runs");
  assert(jobCall, "a job must be created");
  assert(runCall, "a run must be queued");

  const job = jobCall.body as Row;
  const run = runCall.body as Row;
  assertEquals(job.workspace_id, "ws-1");
  assertEquals(job.title, "Gweru South");
  assertEquals(job.status, "planned");
  assertEquals(job.created_by, "user-1");
  assertEquals(job.project_id, PROJECT, "a single-project workspace is filed automatically");
  // The specification travels in description so opening the job restores it.
  const spec = JSON.parse(job.description as string) as Row;
  assertEquals(spec.category, "minerals");
  assertEquals(spec.latitude, -19.5);
  assertEquals(spec.longitude, 29.8);
  assertEquals(spec.halfDeg, 0.06);
  // The run points at the job AND the project, exactly as the workbench's own
  // launch does.
  assertEquals(run.job_id, job.id);
  assertEquals(run.project_id, PROJECT, "the run carries the project too");
  assertEquals(run.workspace_id, "ws-1");
  // The run records the ground it covers, and the launch reports it as free.
  assertEquals(run.surface_area_km2, 169, "the measured area travels with the run");
  assertEquals(run.quoted_credits ?? null, null);
  assertEquals(run.credit_quote ?? null, null);
  assertEquals(result.cost, "free");
  assertEquals(result.job_id, job.id);
  assertEquals(result.project_id, PROJECT);
  assertEquals(result.project_name, "Gweru South Grid");
  // The reply must carry the verbatim handoff block the app's button parses.
  assertStringIncludes(
    result.reply_instructions,
    `[WORKBENCH runId=${result.run_id} jobId=${result.job_id} projectId=${PROJECT}]`,
  );
  // The project resolves BEFORE the run is queued, and before the ground is
  // measured: no run is ever filed under a guessed or missing project.
  const projectRead = calls.findIndex((c) => c.method === "GET" && c.path.startsWith("projects?"));
  const areaMeasure = calls.findIndex((c) => c.path === "rpc/survey_surface_area_km2");
  const runInsert = calls.findIndex((c) => c.method === "POST" && c.path === "survey_runs");
  assert(
    projectRead >= 0 && areaMeasure >= 0 && runInsert >= 0,
    "the launch reads the project, measures the ground, then queues the run",
  );
  assert(
    projectRead < areaMeasure && areaMeasure < runInsert,
    "the project must resolve before the run is queued",
  );
  // Surveying is free: no credit is charged, refunded or read as a balance.
  assertEquals(
    creditTouches(calls),
    [],
    "the area measurement is the only RPC a free launch reaches",
  );
});

Deno.test("an explicit project_id wins over every other signal", async () => {
  const other = "aaaaaaaa-0000-4000-8000-000000000002";
  const { db, calls } = launchDb({
    projects: [
      { id: PROJECT, name: "Gweru South Grid" },
      { id: other, name: "Kwekwe North" },
    ],
  });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", { ...LAUNCH_ARGS, project_id: other }, PROJECT),
  ) as { success: boolean; project_id: string };

  assertEquals(result.success, true);
  assertEquals(result.project_id, other, "the explicit id beats the session project");
  const jobCall = calls.find((c) => c.method === "POST" && c.path === "jobs");
  assertEquals((jobCall?.body as Row).project_id, other);
});

Deno.test("an explicit project_name resolves case-insensitively", async () => {
  const { db } = launchDb();
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", { ...LAUNCH_ARGS, project_name: "GWERU SOUTH GRID" }),
  ) as { success: boolean; project_id: string; project_name: string };

  assertEquals(result.success, true);
  assertEquals(result.project_id, PROJECT);
  assertEquals(result.project_name, "Gweru South Grid");
});

Deno.test("an unknown project id refuses before the ground is measured or queued", async () => {
  const { db, calls } = launchDb();
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", { ...LAUNCH_ARGS, project_id: "bbbbbbbb-0000-4000-8000-000000000009" }),
  ) as { error: string };

  assertEquals(result.error, "PROJECT_NOT_FOUND");
  assertEquals(
    creditTouches(calls),
    [],
    "a refused project must not reach a credit RPC",
  );
  assertEquals(
    calls.filter((c) => c.method === "POST"),
    [],
    "a refused project must not measure, create a job or queue a run",
  );
});

Deno.test("a project name matching several rows refuses instead of guessing", async () => {
  const { db, calls } = launchDb({
    projects: [
      { id: PROJECT, name: "Gweru South Grid" },
      { id: "aaaaaaaa-0000-4000-8000-000000000002", name: "gweru south grid" },
    ],
  });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", { ...LAUNCH_ARGS, project_name: "Gweru South Grid" }),
  ) as { error: string };

  assertEquals(result.error, "PROJECT_AMBIGUOUS");
  assertEquals(creditTouches(calls), [], "an ambiguous name must not reach a credit RPC");
  assert(
    !calls.some((c) => c.method === "POST"),
    "an ambiguous name must not measure or queue anything",
  );
});

Deno.test("several projects and no signal ask the operator instead of picking one", async () => {
  const { db, calls } = launchDb({
    projects: [
      { id: PROJECT, name: "Gweru South Grid" },
      { id: "aaaaaaaa-0000-4000-8000-000000000002", name: "Kwekwe North" },
    ],
  });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS),
  ) as { error: string; message: string };

  assertEquals(result.error, "PROJECT_REQUIRED");
  assertStringIncludes(result.message, "Gweru South Grid");
  assertStringIncludes(result.message, "Kwekwe North");
  assertEquals(creditTouches(calls), [], "an unfiled survey must not reach a credit RPC");
  assert(
    !calls.some((c) => c.method === "POST" && c.path === "jobs"),
    "no job may be created for an unfiled survey",
  );
});

Deno.test("the session's project anchors the launch when no argument names one", async () => {
  const sessionProject = "aaaaaaaa-0000-4000-8000-000000000003";
  const { db, calls } = launchDb({
    projects: [
      { id: PROJECT, name: "Gweru South Grid" },
      { id: sessionProject, name: "Kwekwe North" },
    ],
  });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS, sessionProject),
  ) as { success: boolean; project_id: string };

  assertEquals(result.success, true);
  assertEquals(result.project_id, sessionProject);
  const runCall = calls.find((c) => c.method === "POST" && c.path === "survey_runs");
  assertEquals((runCall?.body as Row).project_id, sessionProject);
});

Deno.test("a stale session project falls through to the operator question", async () => {
  const { db, calls } = launchDb({
    projects: [
      { id: PROJECT, name: "Gweru South Grid" },
      { id: "aaaaaaaa-0000-4000-8000-000000000002", name: "Kwekwe North" },
    ],
  });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS, "cccccccc-0000-4000-8000-000000000099"),
  ) as { error: string };

  assertEquals(result.error, "PROJECT_REQUIRED");
  assertEquals(creditTouches(calls), [], "a stale session project must not reach a credit RPC");
  assert(
    !calls.some((c) => c.method === "POST"),
    "a stale session project must not measure or queue anything",
  );
});

Deno.test("a workspace with no projects cannot file a survey", async () => {
  const { db, calls } = launchDb({ projects: [] });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS),
  ) as { error: string };

  assertEquals(result.error, "NO_PROJECT");
  assertEquals(creditTouches(calls), [], "a survey with nowhere to file must not reach a credit RPC");
  assert(
    !calls.some((c) => c.method === "POST"),
    "a survey with nowhere to file must not measure or queue anything",
  );
});

Deno.test("a failed run insert removes the orphaned job and refunds nothing", async () => {
  const { db, calls } = launchDb({ failRunInsert: true });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS),
  ) as { error: string };

  assertEquals(result.error, "QUEUE_INSERT_FAILED");
  const jobDelete = calls.find((c) => c.method === "PATCH" && c.path.startsWith("jobs?"));
  assert(jobDelete, "the job created for the failed queue must be removed");
  assertEquals((jobDelete.body as Row)._deleted, true);
  assertEquals(
    creditTouches(calls),
    [],
    "nothing was charged, so a failed queue refunds nothing",
  );
});

Deno.test("a failed job insert queues nothing and refunds nothing", async () => {
  const { db, calls } = launchDb({ failJobInsert: true });
  const result = JSON.parse(
    await launchSatelliteSurvey(db, OPTS, "user-1", LAUNCH_ARGS),
  ) as { error: string };

  assertEquals(result.error, "JOB_INSERT_FAILED");
  assert(
    !calls.some((c) => c.method === "POST" && c.path === "survey_runs"),
    "no run may be queued when the job insert failed",
  );
  assertEquals(
    creditTouches(calls),
    [],
    "nothing was charged, so a failed job insert refunds nothing",
  );
});

// ── Free surveying: the quote describes the survey, it does not price it ────
//
// The quote used to read the workspace's credit balance and price the run. It
// now measures the ground the run will cover and reports the survey as free,
// so an operator confirms a specification rather than a cost.

Deno.test("a quote measures the ground and prices nothing", async () => {
  const { db, calls } = launchDb({ areaKm2: 668.4 });
  const result = JSON.parse(
    await quoteSatelliteSurvey(db, OPTS, {
      category: "water",
      latitude: -19.5,
      longitude: 29.8,
      half_deg: 0.06,
    }),
  ) as {
    can_run: boolean;
    surface_area_km2: number;
    surface_area_ha: number;
    cost: string;
    message: string;
  };

  assertEquals(result.can_run, true);
  assertEquals(result.surface_area_km2, 668.4);
  assertEquals(result.surface_area_ha, 66840, "hectares are the square kilometres times one hundred");
  assertEquals(result.cost, "free");
  assertStringIncludes(result.message, "free");
  const areaCall = calls.find((c) => c.path === "rpc/survey_surface_area_km2");
  assert(areaCall, "the quote measures the ground it describes");
  assertEquals((areaCall.body as Row).p_latitude, -19.5);
  assertEquals((areaCall.body as Row).p_half_deg, 0.06);
  assertEquals(creditTouches(calls), [], "a quote must not touch a credit RPC or account");
});

Deno.test("a quote still runs when the ground cannot be measured", async () => {
  const { db, calls } = launchDb({ failArea: true });
  const result = JSON.parse(
    await quoteSatelliteSurvey(db, OPTS, { category: "water", latitude: -19.5, longitude: 29.8 }),
  ) as {
    can_run: boolean;
    surface_area_km2: number | null;
    surface_area_ha: number | null;
    cost: string;
    message: string;
  };

  // A measurement is a description, not a gate: the survey is still free to run.
  assertEquals(result.can_run, true);
  assertEquals(result.surface_area_km2, null);
  assertEquals(result.surface_area_ha, null);
  assertEquals(result.cost, "free");
  assertStringIncludes(result.message, "unmeasured area");
  assertEquals(creditTouches(calls), [], "a failed measurement must not fall back to credits");
});
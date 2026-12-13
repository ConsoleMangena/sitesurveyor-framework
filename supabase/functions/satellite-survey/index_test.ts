import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { start, validate } from "./index.ts";

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER_WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000002";
const JOB = "bbbbbbbb-0000-4000-8000-000000000001";
const PROJECT = "cccccccc-0000-4000-8000-000000000001";
const OTHER_PROJECT = "cccccccc-0000-4000-8000-000000000002";
const BODY = {
  workspaceId: WORKSPACE, jobId: JOB, latitude: -19.5, longitude: 29.8,
  halfDeg: 0.06, categories: ["water"], clientName: "Test site",
};
type Row = Record<string, unknown>;

function fixture() {
  const store: Record<string, Row[]> = {
    workspace_members: [{ workspace_id: WORKSPACE, user_id: "user-1", status: "active" }],
    jobs: [{ id: JOB, workspace_id: WORKSPACE, project_id: PROJECT, _deleted: false, archived_at: null }],
    projects: [{ id: PROJECT, workspace_id: WORKSPACE, _deleted: false, archived_at: null }],
  };
  const calls: { path: string; body?: Row }[] = [];
  const failures = new Set<string>();
  const client = createClient("https://survey.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const path = url.pathname.replace("/rest/v1/", "");
        const body = init?.body ? JSON.parse(String(init.body)) as Row : undefined;
        calls.push({ path, body });
        if (failures.has(path)) {
          return new Response(JSON.stringify({ message: "Lookup failed" }), { status: 500 });
        }
        let result: unknown;
        if (path === "rpc/survey_surface_area_km2") {
          result = 668.4;
        } else if (path === "survey_runs" && init?.method === "POST") {
          result = body;
        } else {
          result = (store[path] ?? []).filter((row) => {
            for (const [key, value] of url.searchParams) {
              if (value.startsWith("eq.") && String(row[key]) !== value.slice(3)) return false;
              if (value === "is.null" && row[key] !== null) return false;
            }
            return true;
          });
        }
        return new Response(JSON.stringify(result), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      },
    },
  });
  const request = (overrides: Row = {}) => start(new Request("https://survey.test", {
    method: "POST", body: JSON.stringify({ ...BODY, ...overrides }),
  }), {
    getCaller: async () => ({ id: "user-1", email: null, emailConfirmed: true }),
    adminClient: () => client,
  });
  return { store, calls, failures, request };
}

Deno.test("queue priority defaults to 0 and accepts -100..100", () => {
  assertEquals(validate(BODY).input?.priority, 0);
  assertEquals(validate({ ...BODY, priority: 50 }).input?.priority, 50);
  assertEquals(validate({ ...BODY, priority: -100 }).input?.priority, -100);
});

Deno.test("out-of-range or fractional priority is rejected", () => {
  for (const priority of [101, -101, 1.5, "high"]) {
    const { problems } = validate({ ...BODY, priority });
    assertEquals(problems, ["Priority must be an integer between -100 and 100."], `priority=${priority}`);
  }
});

Deno.test("batch id and recurrence default to none/null and accept valid values", () => {
  assertEquals(validate(BODY).input?.batchId, null);
  assertEquals(validate(BODY).input?.recurrence, "none");
  const batch = "dddddddd-0000-4000-8000-000000000001";
  const input = validate({ ...BODY, batchId: batch.toUpperCase(), recurrence: "weekly" }).input;
  assertEquals(input?.batchId, batch);
  assertEquals(input?.recurrence, "weekly");
});

Deno.test("a malformed batch id or unknown recurrence is rejected", () => {
  assertEquals(
    validate({ ...BODY, batchId: "not-a-uuid" }).problems,
    ["The batch id must be a valid id."],
  );
  assertEquals(
    validate({ ...BODY, recurrence: "yearly" }).problems,
    ["Recurrence must be one of: none, weekly, monthly."],
  );
});

Deno.test("valid job/project IDs remain distinct; optional project IDs stay null", () => {
  assertEquals(validate(BODY).input?.projectId, null);
  assertEquals(validate({ ...BODY, projectId: null }).input?.projectId, null);
  const input = validate({ ...BODY, jobId: JOB.toUpperCase(), projectId: PROJECT.toUpperCase() }).input;
  assertEquals(input?.jobId, JOB);
  assertEquals(input?.projectId, PROJECT);
});

for (const jobId of [undefined, null, "", "not-a-uuid", 42, {}, "bbbbbbbb-0000-4000-0000-000000000001"]) {
  Deno.test(`invalid job ID ${JSON.stringify(jobId)} is not replaced by a project ID`, async () => {
    const { calls, request } = fixture();
    const response = await request({ jobId, projectId: PROJECT });
    assertEquals(response.status, 400);
    assertEquals(calls, [], "invalid IDs must not reach membership, billing or inserts");
  });
}

for (const projectId of ["", "not-a-uuid", 42, {}]) {
  Deno.test(`invalid project ID ${JSON.stringify(projectId)} is rejected`, async () => {
    const { calls, request } = fixture();
    assertEquals((await request({ projectId })).status, 400);
    assertEquals(calls, []);
  });
}

Deno.test("malformed request bodies and workspace IDs fail validation", () => {
  for (const body of [null, [], "text", 42, { ...BODY, workspaceId: JOB.slice(1) }]) {
    assertEquals(validate(body).input, undefined);
  }
});

for (const projectId of [undefined, null, PROJECT]) {
  Deno.test(`job supplies the canonical project before the run is queued (${projectId})`, async () => {
    const { calls, request } = fixture();
    const response = await request({ projectId });
    assertEquals(response.status, 200);
    assertEquals(calls.map((call) => call.path), [
      "workspace_members", "jobs", "projects", "rpc/survey_surface_area_km2", "survey_runs",
    ]);
    const run = (await response.json()).run;
    assertEquals(run.job_id, JOB);
    assertEquals(run.project_id, PROJECT);
  });
}

Deno.test("unassigned jobs remain intentionally project-less", async () => {
  const { store, calls, request } = fixture();
  store.jobs[0].project_id = null;
  const response = await request({ projectId: null });
  assertEquals(response.status, 200);
  assertEquals((await response.json()).run.project_id, null);
  assertEquals(calls.some((call) => call.path === "projects"), false);
});

const rejectedCases: { name: string; mutate: (store: Record<string, Row[]>) => void; projectId?: string }[] = [
  { name: "missing job", mutate: (store) => { store.jobs = []; } },
  { name: "foreign workspace job", mutate: (store) => { store.jobs[0].workspace_id = OTHER_WORKSPACE; } },
  { name: "archived job", mutate: (store) => { store.jobs[0].archived_at = "2026-11-01"; } },
  { name: "deleted job", mutate: (store) => { store.jobs[0]._deleted = true; } },
  { name: "mismatching project", mutate: () => {}, projectId: OTHER_PROJECT },
  { name: "legacy mirrored job ID", mutate: () => {}, projectId: JOB },
  { name: "invented project on unassigned job", mutate: (store) => { store.jobs[0].project_id = null; }, projectId: PROJECT },
  { name: "foreign linked project", mutate: (store) => { store.projects[0].workspace_id = OTHER_WORKSPACE; } },
  { name: "missing linked project", mutate: (store) => { store.projects = []; } },
  { name: "archived linked project", mutate: (store) => { store.projects[0].archived_at = "2026-11-01"; } },
  { name: "deleted linked project", mutate: (store) => { store.projects[0]._deleted = true; } },
];
for (const scenario of rejectedCases) {
  Deno.test(`${scenario.name} cannot queue a run`, async () => {
    const { store, calls, request } = fixture();
    scenario.mutate(store);
    assertEquals((await request({ projectId: scenario.projectId })).status, 400);
    assertEquals(calls.some((call) => call.body !== undefined), false);
  });
}

Deno.test("membership remains required before privileged relation lookups", async () => {
  const { store, calls, request } = fixture();
  store.workspace_members = [];
  assertEquals((await request()).status, 403);
  assertEquals(calls.map((call) => call.path), ["workspace_members"]);
});

for (const table of ["jobs", "projects"]) {
  Deno.test(`${table} lookup errors fail closed before charging`, async () => {
    const { calls, failures, request } = fixture();
    failures.add(table);
    await assertRejects(request);
    assertEquals(calls.some((call) => call.body !== undefined), false);
  });
}

Deno.test("a survey queues free, with the ground it covers recorded", async () => {
  const { store, calls, request } = fixture();
  store.workspace_settings = [{ workspace_id: WORKSPACE, settings: { credit_budget: 30 } }];
  store.workspace_ai_credit_transactions = [
    { workspace_id: WORKSPACE, kind: "usage", credits_delta: -25 },
  ];

  const response = await request();

  assertEquals(response.status, 200);
  const run = (await response.json()).run;
  // No credit was quoted, charged, refunded, or read as a balance.
  assertEquals(
    calls.some((call) => call.path.startsWith("rpc/") && call.path !== "rpc/survey_surface_area_km2"),
    false,
  );
  assertEquals(calls.some((call) => call.path === "workspace_ai_credit_accounts"), false);
  assertEquals(calls.some((call) => call.path === "workspace_ai_credit_transactions"), false);
  assertEquals(calls.some((call) => call.path === "notifications"), false);
  assertEquals(run.quoted_credits ?? null, null);
  assertEquals(run.credit_quote ?? null, null);
  assertEquals(run.surface_area_km2, 668.4);
  assertEquals(run.logs.includes("Free survey — no credits charged"), true);
});

Deno.test("a missing surface area leaves the column empty, not the survey", async () => {
  const { calls, request } = fixture();
  const response = await request();
  assertEquals(response.status, 200);
  assertEquals(calls.some((call) => call.path === "rpc/survey_surface_area_km2"), true);
});

Deno.test("weights/constraints/polygon default empty and validate shape", () => {
  const base = validate(BODY);
  assertEquals(base.input?.weights, {});
  assertEquals(base.input?.constraints, {});
  assertEquals(base.input?.aoiPolygon, null);

  const ok = validate({
    ...BODY,
    weights: { water: { slope: 0.25, twi: 0.2 } },
    constraints: { hazard: ["floodway"] },
    aoiPolygon: [[29.7, -19.6], [30.0, -19.6], [30.0, -19.4]],
  });
  assertEquals(ok.problems, []);
  assertEquals(ok.input?.weights, { water: { slope: 0.25, twi: 0.2 } });
  assertEquals(ok.input?.constraints, { hazard: ["floodway"] });
  assertEquals(ok.input?.aoiPolygon?.length, 3);

  assertEquals(
    validate({ ...BODY, weights: { water: { slope: 1.5 } } }).problems,
    ["Weight water.slope must be a number between 0 and 1."],
  );
  assertEquals(
    validate({ ...BODY, weights: { crypto: { slope: 0.5 } } }).problems,
    ["Unknown weight category: crypto."],
  );
  assertEquals(
    validate({ ...BODY, constraints: { hazard: ["nope"] } }).problems,
    ["Unknown hazard constraint: nope."],
  );
  assertEquals(
    validate({ ...BODY, aoiPolygon: [[29.7, -19.6], [30.0, -19.6]] }).problems,
    ["The AOI polygon must be at least 3 [lon, lat] corners within lon/lat ranges."],
  );
});

Deno.test("AOIs outside the DE Africa envelope are accepted for the STAC fallback", () => {
  assertEquals(validate({ ...BODY, latitude: 51.5, longitude: -0.12 }).problems, []);
  assertEquals(
    validate({ ...BODY, latitude: 85 }).problems.some((p) => p.includes("outside the satellite coverage")),
    true,
  );
});

Deno.test("sandbox session defaults null, round-trips, and is size-capped", () => {
  assertEquals(validate(BODY).input?.sandboxSession, null);
  const session = { aoi: { lat: -19.5, lon: 29.85 }, sources: { dem: "dem_cop_30" } };
  const ok = validate({ ...BODY, sandboxSession: session });
  assertEquals(ok.problems, []);
  assertEquals(ok.input?.sandboxSession, session);
  assertEquals(
    validate({ ...BODY, sandboxSession: [1, 2] }).problems,
    ["The sandbox session must be an object."],
  );
  const big = { blob: "x".repeat(1_100_000) };
  assertEquals(
    validate({ ...BODY, sandboxSession: big }).problems,
    ["The sandbox session is too large (over 1 MB)."],
  );
});

Deno.test("geodetic overlay ids are validated inside dataSources.geodetic", () => {
  assertEquals(validate(BODY).problems, []);
  const ok = validate({ ...BODY, dataSources: { geodetic: "swot, grace-fo" } });
  assertEquals(ok.problems, []);
  assertEquals(ok.input?.dataSources.geodetic, "swot, grace-fo");
  const bad = validate({ ...BODY, dataSources: { geodetic: "swot,hubble" } });
  assertEquals(bad.problems, ["Unknown geodetic overlay: hubble."]);
  // Geodetic satellite gravity is an overlay too, not a separate data source.
  const gravity = validate({ ...BODY, dataSources: { geodetic: "goco06s" } });
  assertEquals(gravity.problems, []);
  const wrongType = validate({ ...BODY, dataSources: { geodetic: ["swot"] } });
  assertEquals(wrongType.problems, ["The geodetic overlay list must be a comma-separated string."]);
});

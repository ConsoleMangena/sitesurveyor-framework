// Deterministic unit checks for the AI skill store (router, context
// formatting, auto-promotion). No model required — pure logic against the
// in-memory fixture. Run: `npm run ai:skills-check`.

import {
  selectSkills,
  formatSkillContext,
  promoteExample,
  parseExamples,
  type Skill,
} from "../../supabase/functions/_shared/skills.ts";
import type { Db, DbFetchOpts } from "../../supabase/functions/_shared/memory.ts";
import { seed } from "./fixtures.ts";

const skills = (seed as unknown as { ai_skills: Record<string, unknown>[] }).ai_skills.map(
  (s: Record<string, unknown>) => ({
    ...s,
    examples: parseExamples(s.examples),
  }),
) as Skill[];

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean): void {
  if (cond) {
    pass += 1;
    console.log("PASS", name);
  } else {
    fail += 1;
    console.log("FAIL", name);
  }
}

// Router selects the relevant skill for each prompt shape.
check(
  "router->overdue",
  selectSkills("Please close all the overdue invoices", skills).some(
    (s) => s.key === "close-overdue-invoices",
  ),
);
check(
  "router->quote",
  selectSkills("Build a quote with line items", skills).some((s) => s.key === "create-quote"),
);
check(
  "router->CAD",
  selectSkills("Draw a CAD layer for the boundary", skills).some((s) => s.key === "default-cad-layers"),
);
check(
  "router->delete",
  selectSkills("Delete contact abc", skills).some((s) => s.key === "destructive-action-policy"),
);
check(
  "router->max3",
  selectSkills("draw CAD, close overdue invoices and delete x", skills).length <= 3,
);
check("router->nomatch", selectSkills("what is the weather", skills).length === 0);

// EO domain-interpretation skills route on their domain nouns. The survey
// lifecycle stays in the system prompt; these only aid reading the dossier.
check(
  "router->eo-hazard",
  selectSkills("Is this site safe to build on? Check flood and slope hazard", skills).some(
    (s) => s.key === "eo-hazard-interpretation",
  ),
);
check(
  "router->eo-minerals",
  selectSkills("Interpret the mineral prospectivity results", skills).some(
    (s) => s.key === "eo-minerals-interpretation",
  ),
);
check(
  "router->eo-water",
  selectSkills("What did the groundwater borehole survey find?", skills).some(
    (s) => s.key === "eo-water-interpretation",
  ),
);
check(
  "router->eo-soil",
  selectSkills("How suitable is this soil for crops and erosion risk?", skills).some(
    (s) => s.key === "eo-soil-interpretation",
  ),
);

// Context rendering includes the skill body and a clear section header.
const ctx = formatSkillContext(selectSkills("close overdue invoices", skills));
check("ctx-body", ctx.includes("close_overdue_invoices"));
check("ctx-header", ctx.includes("SKILLS"));

// Auto-promotion: insert, dedupe by prompt, bound by max.
const rows: Record<string, { id: string; key: string; examples: unknown[] }> = {};
rows.c1 = { id: "c1", key: "close-overdue-invoices", examples: [] };
const byKey = (k: string) => Object.values(rows).find((r) => r.key === k);
const fakeDb = {
  async supabaseFetch(opts: DbFetchOpts): Promise<{ ok: boolean; status: number; json: unknown[]; count: number }> {
    const body = opts.body as { examples?: unknown[] } | undefined;
    const q = (opts.path.split("?")[1] ?? "");
    const g = q.match(/(?:key|id)=eq\.([^&]+)/);
    if (!g) return { ok: true, status: 200, json: [], count: 0 };
    const val = decodeURIComponent(g[1]);
    const row = byKey(val) ?? Object.values(rows).find((r) => r.id === val);
    if (opts.method === "GET") {
      return {
        ok: true,
        status: 200,
        json: row ? [{ id: row.id, examples: row.examples }] : [],
        count: row ? 1 : 0,
      };
    }
    if (opts.method === "PATCH" && row && body?.examples) {
      row.examples = body.examples;
    }
    return { ok: true, status: 200, json: row ? [row] : [], count: row ? 1 : 0 };
  },
};
const dbOpts: { supabaseFetch: Db["supabaseFetch"] } = {
  supabaseFetch: fakeDb.supabaseFetch.bind(fakeDb),
};
const dbCfg = { supabaseUrl: "https://x.invalid", serviceKey: "k" };
await promoteExample(dbOpts, dbCfg, "close-overdue-invoices", {
  prompt: "Close overdue",
  tools: [{ name: "close_overdue_invoices", args: {} }],
  result: "done",
});
check("promote-inserted", (byKey("close-overdue-invoices")?.examples ?? []).length === 1);
await promoteExample(dbOpts, dbCfg, "close-overdue-invoices", {
  prompt: "Close overdue",
  tools: [],
  result: "done",
});
check("promote-dedup", (byKey("close-overdue-invoices")?.examples ?? []).length === 1);
await promoteExample(dbOpts, dbCfg, "close-overdue-invoices", {
  prompt: "Close other ones",
  tools: [],
  result: "done2",
});
check("promote-add", (byKey("close-overdue-invoices")?.examples ?? []).length === 2);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

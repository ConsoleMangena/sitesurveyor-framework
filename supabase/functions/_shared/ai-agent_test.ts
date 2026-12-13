import { assertEquals, assertExists } from "jsr:@std/assert@1";
import { executeTool, runAgent } from "./ai-agent.ts";
import { deriveCitations, mergeCitations } from "./citations.ts";

// The guardrails, exercised without a network or a database: a scripted model
// and a scripted Supabase, so a change to a prompt or a tool cannot quietly
// remove the confirmation gate, the tenant boundary or the loop cap.

const SUPABASE = "https://example.supabase.co";
const KEY = "service-key";

type Call = { url: string; init?: RequestInit };

/** A Supabase + storage double: routes answer from a table of canned replies. */
function fakeSupabase(routes: {
  rest?: Record<string, unknown>;
  storage?: Uint8Array;
  calls: Call[];
}): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    routes.calls.push({ url, init });

    if (url.includes("/storage/v1/object/")) {
      const body = (routes.storage ?? new Uint8Array()).slice().buffer as ArrayBuffer;
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    for (const [needle, payload] of Object.entries(routes.rest ?? {})) {
      if (url.includes(needle)) {
        return Promise.resolve(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  }) as typeof fetch;
}

/** An OpenAI-compatible SSE stream carrying one assistant turn. */
function sse(chunks: unknown[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

function textChunk(text: string) {
  return { choices: [{ delta: { content: text }, finish_reason: null }] };
}

function toolChunk(name: string, args: unknown, index = 0) {
  return {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index,
              id: `call_${index}`,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  };
}

/** A scripted provider: each model call shifts one response off the queue. */
function fakeProvider(responses: (() => Response)[]): { impl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/integrate.api.nvidia.com") || url.includes("/api.mistral.ai")) {
      const next = responses.shift();
      if (!next) return Promise.resolve(new Response("no scripted response", { status: 500 }));
      return Promise.resolve(next());
    }
    if (url.includes("/rest/v1/")) {
      return Promise.resolve(new Response("[]", { status: 200 }));
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  }) as typeof fetch;
  return { impl, calls };
}

/** Run the agent to completion, collecting its events. */
async function collect(opts: Parameters<typeof runAgent>[0]) {
  const events = [];
  for await (const event of runAgent(opts)) events.push(event);
  return events;
}

const baseOptions = {
  history: [],
  userMessage: "how many invoices are overdue?",
  nvidiaApiKey: "nvapi-test",
  supabaseUrl: SUPABASE,
  serviceKey: KEY,
  workspaceId: "11111111-1111-4111-8111-111111111111",
};

const ctx = {
  supabaseUrl: SUPABASE,
  serviceKey: KEY,
  workspaceId: "11111111-1111-4111-8111-111111111111",
  schemas: new Map(),
};

Deno.test("a delete without confirmation never runs", async () => {
  const result = await executeTool(
    "delete_site_record",
    JSON.stringify({ table: "invoices", id: "22222222-2222-4222-8222-222222222222", confirmed: false }),
    ctx,
  );
  const parsed = JSON.parse(result) as { status?: string };
  assertEquals(parsed.status, "pending_confirmation");
});

Deno.test("a filter that widens the tenant boundary is refused", async () => {
  const result = await executeTool(
    "query_site_data",
    JSON.stringify({
      table: "invoices",
      filters: [{ column: "workspace_id", op: "eq", value: "33333333-3333-4333-8333-333333333333" }],
    }),
    ctx,
  );
  const parsed = JSON.parse(result) as { error?: string };
  assertEquals(parsed.error?.includes("workspace") ?? false, true);
});

Deno.test("a query earns citations for the rows it read", async () => {
  const rows = [
    { id: "44444444-4444-4444-8444-444444444444", invoice_number: "INV-1", total: 10 },
    { id: "55555555-5555-4555-8555-555555555555", invoice_number: "INV-2", total: 20 },
  ];
  const result = await executeTool(
    "query_site_data",
    JSON.stringify({ table: "invoices", limit: 5 }),
    {
      ...ctx,
      fetchImpl: fakeSupabase({ rest: { invoices: rows }, calls: [] }),
    },
  );
  const citations = deriveCitations("query_site_data", { table: "invoices" }, result);
  assertEquals(citations[0]?.label, "2 invoices");
  assertEquals(citations[0]?.view, "invoices");
  assertEquals(citations.slice(1).map((c) => c.label), ["INV-1", "INV-2"]);
  assertExists(citations[1]?.id);
});

Deno.test("citations dedupe across rounds", () => {
  const first = [{ kind: "table" as const, table: "invoices", label: "3 invoices" }];
  const second = [
    { kind: "table" as const, table: "invoices", label: "3 invoices" },
    { kind: "file" as const, label: "report.pdf" },
  ];
  assertEquals(mergeCitations(first, second).map((c) => c.label), ["3 invoices", "report.pdf"]);
});

Deno.test("the loop stops when the model repeats itself, and still answers", async () => {
  // Every round asks for the same call. MAX_IDENTICAL_CALLS is 2, so the third
  // round is refused and the turn wraps up instead of burning all eight.
  const repeated = () => sse([toolChunk("count_site_data", { table: "invoices" })]);
  const provider = fakeProvider([
    repeated,
    repeated,
    repeated,
    () => sse([textChunk("There are 0 overdue invoices.")]),
  ]);

  const events = await collect({ ...baseOptions, fetchImpl: provider.impl });
  const toolEvents = events.filter((event) => event.type === "tool");
  assertEquals(toolEvents.length <= 3, true, "the identical call cannot run forever");
  const finals = events.filter((event) => event.type === "final");
  assertEquals(finals.length, 1);
  assertEquals(finals[0]?.type === "final" && finals[0].text.includes("0 overdue"), true);
});

Deno.test("a provider failure surfaces as an error event, not a crash", async () => {
  const provider = fakeProvider([() => new Response("boom", { status: 500 })]);
  const events = await collect({ ...baseOptions, fetchImpl: provider.impl });
  const errors = events.filter((event) => event.type === "error");
  assertEquals(errors.length, 1);
  assertEquals(events.some((event) => event.type === "final"), false);
});

Deno.test("a reply carries the sources its tools read", async () => {
  const provider = fakeProvider([
    () => sse([toolChunk("count_site_data", { table: "invoices" })]),
    () => sse([textChunk("Three invoices are overdue.")]),
  ]);
  // The tool call hits Supabase; the count comes back in the Prefer header.
  const impl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/integrate.api.nvidia.com")) return provider.impl(input, init);
    if (url.includes("/rest/v1/invoices")) {
      return Promise.resolve(
        new Response("[]", { status: 200, headers: { "Content-Range": "0-0/3" } }),
      );
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  }) as typeof fetch;

  const events = await collect({ ...baseOptions, fetchImpl: impl });
  const citationEvents = events.filter((event) => event.type === "citations");
  assertExists(citationEvents[0]);
  assertEquals(
    citationEvents[0]?.type === "citations" && citationEvents[0].items[0]?.label,
    "3 invoices",
  );
});

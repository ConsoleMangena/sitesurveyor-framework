// Deterministic unit checks for the model allowlist + task-complexity router.
// No model required — pure logic. Run: `npm run ai:models-check`.

import {
  ALLOWED_MODELS,
  DEFAULT_MODEL,
  MISTRAL_MODELS,
  NVIDIA_NEMOTRON_MODELS,
  PROVIDER_ENDPOINTS,
  PROVIDER_KEY_ENV,
  STRONG_MODEL,
  isAllowedModel,
  providerFor,
  resolveModel,
  scoreComplexity,
} from "../../supabase/functions/_shared/models.ts";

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

// Allowlist shape: the NVIDIA default plus the selectable Mistral catalog.
check("allowlist-has-default", ALLOWED_MODELS.has(DEFAULT_MODEL));
check("allowlist-has-strong", ALLOWED_MODELS.has(STRONG_MODEL));
check(
  "allowlist-size",
  ALLOWED_MODELS.size === NVIDIA_NEMOTRON_MODELS.size + MISTRAL_MODELS.size,
);
check("strong-is-default", STRONG_MODEL === DEFAULT_MODEL);

// Mistral catalog: selectable, routed to the Mistral provider.
const MISTRAL_ID = "mistral-large-latest";
check("allowlist-has-mistral", ALLOWED_MODELS.has(MISTRAL_ID));
check("mistral-set-has-id", MISTRAL_MODELS.has(MISTRAL_ID));
check("provider-mistral", providerFor(MISTRAL_ID) === "mistral");
check(
  "mistral-endpoint",
  PROVIDER_ENDPOINTS.mistral === "https://api.mistral.ai/v1/chat/completions",
);
check("mistral-key-env", PROVIDER_KEY_ENV.mistral === "MISTRAL_API_KEY");
check(
  "mistral-resolve-explicit",
  resolveModel(MISTRAL_ID, "simple") === MISTRAL_ID,
);
// Mistral requested but its key is not configured -> falls back to default.
check(
  "mistral-unavailable-falls-back",
  resolveModel(MISTRAL_ID, "simple", new Set([DEFAULT_MODEL])) === DEFAULT_MODEL,
);
check("is-allowed-mistral", isAllowedModel(MISTRAL_ID));

// isAllowedModel + resolveModel: explicit allowed value wins.
check(
  "resolve-explicit-allowed-default",
  resolveModel(DEFAULT_MODEL, "simple") === DEFAULT_MODEL,
);
check(
  "resolve-explicit-allowed-strong",
  resolveModel(STRONG_MODEL, "complex") === STRONG_MODEL,
);

// resolveModel: empty / unknown falls back to default regardless of complexity.
check("resolve-empty-simple", resolveModel(undefined, "simple") === DEFAULT_MODEL);
check("resolve-empty-complex", resolveModel(undefined, "complex") === DEFAULT_MODEL);
check(
  "resolve-unknown-simple",
  resolveModel("not-a-real-model", "simple") === DEFAULT_MODEL,
);
check(
  "resolve-unknown-complex",
  resolveModel("not-a-real-model", "complex") === DEFAULT_MODEL,
);

// NVIDIA NIM allowlist + provider routing.
check("allowlist-has-nemotron-default", ALLOWED_MODELS.has(DEFAULT_MODEL));
check("allowlist-has-nemotron-strong", ALLOWED_MODELS.has(STRONG_MODEL));
check("nemotron-set-size", NVIDIA_NEMOTRON_MODELS.size === 1);
check("nemotron-set-nonempty", NVIDIA_NEMOTRON_MODELS.size >= 1);
check(
  "nemotron-ids-are-namespaced",
  [...NVIDIA_NEMOTRON_MODELS].every((m) => m.startsWith("nvidia/")),
);
check("provider-nvidia", providerFor(DEFAULT_MODEL) === "nvidia-nim");
check("provider-nvidia-strong", providerFor(STRONG_MODEL) === "nvidia-nim");
check("provider-unknown-defaults-nvidia", providerFor("wat") === "nvidia-nim");
check(
  "nvidia-endpoint",
  PROVIDER_ENDPOINTS["nvidia-nim"] === "https://integrate.api.nvidia.com/v1/chat/completions",
);
check("nvidia-key-env", PROVIDER_KEY_ENV["nvidia-nim"] === "NVIDIA_API_KEY");

// Availability-aware resolution.
check("resolve-explicit-nemotron", resolveModel(DEFAULT_MODEL, "simple") === DEFAULT_MODEL);
check(
  "resolve-explicit-nemotron-available",
  resolveModel(DEFAULT_MODEL, "simple", new Set([STRONG_MODEL])) === DEFAULT_MODEL,
);
check(
  "resolve-complex-with-only-model",
  resolveModel(undefined, "complex", new Set([DEFAULT_MODEL])) === DEFAULT_MODEL,
);
check(
  "resolve-nothing-available-still-returns-the-model",
  resolveModel(undefined, "complex", new Set()) === DEFAULT_MODEL,
);

// isAllowedModel: blanks are allowed (no model == default), unknowns are not.
check("is-allowed-blank", isAllowedModel(undefined));
check("is-allowed-empty", isAllowedModel(""));
check("is-allowed-known-nemotron", isAllowedModel(DEFAULT_MODEL));
check("is-denied-unknown", !isAllowedModel("gpt-4-turbo"));
check("is-denied-typo", !isAllowedModel("openrouter/auto"));

// scoreComplexity: keyword signals escalate to complex.
check("score-delete", scoreComplexity("please delete contact x", 0) === "complex");
check("score-erase", scoreComplexity("ERASE the whole layer", 0) === "complex");
check("score-schedule", scoreComplexity("Schedule job for tomorrow", 0) === "complex");
check(
  "score-create-quote",
  scoreComplexity("create a quote with these line items", 0) === "complex",
);
check("score-overdue", scoreComplexity("close all the overdue invoices", 0) === "complex");
check("score-bulk", scoreComplexity("Bulk import these contacts", 0) === "complex");

// scoreComplexity: simple greetings stay simple.
check("score-hi", scoreComplexity("hi", 0) === "simple");
check(
  "score-count-question",
  scoreComplexity("How many contacts do we have?", 0) === "simple",
);
check(
  "score-short-read",
  scoreComplexity("Show me last 5 invoices", 0) === "simple",
);

// scoreComplexity: long, multi-clause messages escalate even without keywords.
check(
  "score-long-multistep",
  scoreComplexity(
    "Create a new contact, add them to the project, and schedule a meeting for next week so we can review everything together before signing",
    0,
  ) === "complex",
);

// scoreComplexity: selected-skill count >= 2 escalates.
check("score-two-skills", scoreComplexity("hi", 2) === "complex");
check("score-zero-skills", scoreComplexity("hi", 0) === "simple");

// runAgent boundary: an unknown model yields an error event and exits before
// hitting the network. Proves the hard allowlist is enforced at the agent
// core (not just the serve paths).
const { runAgent } = await import("../../supabase/functions/_shared/ai-agent.ts");
async function firstEvent(model: string | undefined) {
  const gen = runAgent({
    history: [],
    userMessage: "hi",
    nvidiaApiKey: "test-key",
    supabaseUrl: "https://x.invalid",
    serviceKey: "k",
    model,
  });
  for await (const ev of gen) return ev;
  return null;
}
const denied = await firstEvent("gpt-4-not-allowed");
check("boundary-denied", denied?.type === "error" && /not in the allowlist/i.test(String((denied as { message?: string }).message)));
const empty = await firstEvent(undefined);
check("boundary-allowed-empty", empty !== null); // falls through; doesn't error on model

async function firstNvidiaNimEvent(model: string) {
  const gen = runAgent({
    history: [],
    userMessage: "hi",
    nvidiaApiKey: "" as unknown as string,
    supabaseUrl: "https://x.invalid",
    serviceKey: "k",
    model,
  });
  for await (const ev of gen) {
    if (ev.type === "error") return ev;
  }
  return null;
}
const nvidiaNoKey = await firstNvidiaNimEvent(DEFAULT_MODEL);
check(
  "boundary-nvidia-no-key",
  nvidiaNoKey?.type === "error" &&
    /nvidia/i.test(String((nvidiaNoKey as { message?: string }).message)),
);

// Mistral selected but MISTRAL_API_KEY unset (nvidia key present): resolves to
// the default model instead of erroring on the missing key.
const mistralNoKey = await firstEvent(MISTRAL_ID);
check(
  "boundary-mistral-no-key-falls-back",
  mistralNoKey?.type !== "error" ||
    !/missing api key/i.test(String((mistralNoKey as { message?: string }).message)),
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

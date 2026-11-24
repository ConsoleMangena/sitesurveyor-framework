// Centralized model allowlist + task-complexity routing for the AI agent.
// Single source of truth shared by both serve paths (ai-chat Edge Function
// and ai-gateway-server Node host). The allowlist is the hard boundary — any
// value not in it falls back to the default.
//
// Two providers, both OpenAI-compatible chat-completions APIs:
//   - NVIDIA NIM at https://integrate.api.nvidia.com/v1, `nvapi-` key
//     (NVIDIA_API_KEY). Free tier.
//   - Mistral at https://api.mistral.ai/v1, `mstrl-` key (MISTRAL_API_KEY).
//     Paid — only reachable on serve paths that bill SiteSurveyor credits.

/**
 * NVIDIA NIM's Nemotron 3 Ultra, the strongest id in the account's catalog.
 * Every id here is live-verified against the account: the free tier exposes
 * only a subset of build.nvidia.com, and an unentitled model fails at call
 * time with a 404 "Function not found for account" rather than at
 * key-validation time.
 */
export const NVIDIA_NEMOTRON_MODELS: ReadonlySet<string> = new Set([
  "nvidia/nemotron-3-ultra-550b-a55b",
]);

/**
 * Mistral's flagship, served from api.mistral.ai. Selectable in the
 * workspace assistant; every turn is billed against SiteSurveyor credits
 * before the model is called.
 */
export const MISTRAL_MODELS: ReadonlySet<string> = new Set([
  "mistral-large-latest",
  "mistral-medium-latest",
]);

/**
 * Models for non-streaming structured (JSON) generation. `mistral-large-latest`
 * is a reasoning model whose thinking can consume the whole `max_tokens`
 * budget before any answer is produced, so JSON jobs use the non-reasoning
 * medium model — fast, plain-string content, reliable `json_object` output.
 */
export const MISTRAL_GENERATION_MODELS: ReadonlySet<string> = new Set([
  "mistral-medium-latest",
]);

/** The model used when nothing (valid) is requested. */
export const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";

/** Alias kept for callers that ask for the escalation target. */
export const STRONG_MODEL = DEFAULT_MODEL;

/** Models users may select. Anything outside silently falls back to DEFAULT_MODEL. */
export const ALLOWED_MODELS: ReadonlySet<string> = new Set([
  ...NVIDIA_NEMOTRON_MODELS,
  ...MISTRAL_MODELS,
]);

export type Complexity = "simple" | "complex";
export type Provider = "nvidia-nim" | "mistral";

/** OpenAI-compatible chat-completions endpoint per provider. */
export const PROVIDER_ENDPOINTS: Readonly<Record<Provider, string>> = {
  "nvidia-nim": "https://integrate.api.nvidia.com/v1/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions",
};

/** Env var holding the provider's API key on each serve path. */
export const PROVIDER_KEY_ENV: Readonly<Record<Provider, string>> = {
  "nvidia-nim": "NVIDIA_API_KEY",
  mistral: "MISTRAL_API_KEY",
};

export function providerFor(model?: string): Provider {
  if (model && MISTRAL_MODELS.has(model.trim())) return "mistral";
  return "nvidia-nim";
}

/**
 * Normalise a chat-completions `content`/`delta.content` value to plain text.
 * NVIDIA NIM sends a plain string; Mistral sends a list of typed parts
 * (`{type:"text", text}` plus e.g. `{type:"thinking", ...}` on reasoning
 * models). Anything else yields "".
 */
export function messageContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === "object" && (part as { type?: unknown }).type === "text"
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join("");
  }
  return "";
}

export function isAllowedModel(requested: string | undefined): boolean {
  if (!requested || !requested.trim()) return true;
  return ALLOWED_MODELS.has(requested.trim());
}

/**
 * Pick a model honouring the user's request and the allowlist. `available` is
 * the set of models whose provider key is configured on this serve path
 * (defaults to the full allowlist). With a single-model catalog every path —
 * simple or complex, requested or not — resolves to DEFAULT_MODEL unless that
 * model is unavailable locally, in which case the first available one wins.
 * Never returns an unknown value.
 */
export function resolveModel(
  requested: string | undefined,
  _complexity: Complexity = "simple",
  available: ReadonlySet<string> = ALLOWED_MODELS,
): string {
  const safe = typeof requested === "string" && ALLOWED_MODELS.has(requested.trim())
    ? requested.trim()
    : "";
  if (safe) return available.has(safe) ? safe : DEFAULT_MODEL;
  if (available.has(DEFAULT_MODEL)) return DEFAULT_MODEL;
  return [...available][0] ?? DEFAULT_MODEL;
}

/** Keyword signals that suggest a multi-step/complex task. */
const COMPLEX_KEYWORDS = [
  /\bdelete\b/i,
  /\berase\b/i,
  /\bschedule\b/i,
  /\bcreate\s+(a\s+)?quote\b/i,
  /\bbuild\s+(a\s+)?quote\b/i,
  /\boverdue\b/i,
  /\bclose\s+(all\s+)?the\s+overdue\b/i,
  /\bmulti[- ]step\b/i,
  /\bmigrate\b/i,
  /\bbulk\b/i,
  /\bimport\b/i,
];

const SIMPLE_MAX_LEN = 80;
const COMPLEX_MIN_SKILLS = 2;

/**
 * Deterministic, model-free complexity score using the Phase 2 router signal
 * (selected skills count) and cheap keyword heuristics. Anything ambiguous
 * stays "simple" so we don't waste the strong model.
 */
export function scoreComplexity(
  userMessage: string,
  selectedSkillCount: number = 0,
): Complexity {
  if (selectedSkillCount >= COMPLEX_MIN_SKILLS) return "complex";
  const msg = userMessage.trim();
  if (msg.length > 200) return "complex";
  for (const re of COMPLEX_KEYWORDS) {
    if (re.test(msg)) return "complex";
  }
  if (msg.length > SIMPLE_MAX_LEN && /[,;]/.test(msg)) return "complex";
  return "simple";
}

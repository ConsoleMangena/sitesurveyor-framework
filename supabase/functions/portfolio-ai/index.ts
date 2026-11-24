// Supabase Edge Function: portfolio-ai
// POST { Authorization: Bearer <user JWT> }
//   body: { workspace_id?, brief?, current?, request_id? }
// Returns { portfolio: {...}, model, remaining_balance }.
//
// The Mistral-powered portfolio studio behind the Professional Portfolio form.
// One call = one `ai.portfolio` charge against the workspace credit ledger,
// spent BEFORE the model is called (fail closed: a charge that cannot be
// recorded runs nothing). If the model call fails or returns unusable output,
// the charge is refunded. The model is always Mistral (mistral-large-latest
// from the shared allowlist) — the NVIDIA free tier is not used here.

import {
  MISTRAL_GENERATION_MODELS,
  PROVIDER_ENDPOINTS,
  messageContentToText,
  resolveModel,
} from "../_shared/models.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Required for this function: it exists to run the Mistral model. Without it
// the endpoint is disabled before any credit is spent.
const MISTRAL_API_KEY = Deno.env.get("MISTRAL_API_KEY") ?? "";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

interface AuthUser {
  id: string;
}

async function authenticate(req: Request): Promise<AuthUser | null> {
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) return null;
  const user = (await res.json()) as { id?: string };
  return user.id ? { id: user.id } : null;
}

async function rest<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; json: T | null }> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: T | null = null;
  try {
    json = text ? (JSON.parse(text) as T) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json: json as T | null };
}

async function rpc<T>(
  fn: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; json: T | null; message: string }> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: T | null = null;
  try {
    json = text ? (JSON.parse(text) as T) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, message: text.slice(0, 300) };
}

// ── AI credit accounting ───────────────────────────────────────────────────
// Same contract as ai-chat: idempotent on (workspace, operation_id); the
// operation id binds the client request id to the brief it was issued for.
const AI_CREDITS_OPERATION = "ai.portfolio";

async function operationIdFor(requestId: string, brief: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${requestId}\n${brief}`),
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `portfolio-ai:${hex.slice(0, 48)}`;
}

async function charge(
  workspaceId: string,
  userId: string,
  operationId: string,
  description: string,
): Promise<{ ok: boolean; status?: number; error?: string; remaining?: number }> {
  const res = await rpc<
    { transaction_id: string; remaining_balance: number; credits_charged: number }[]
  >("spend_workspace_ai_credits", {
    p_workspace_id: workspaceId,
    p_user_id: userId,
    p_operation_id: operationId,
    p_operation: AI_CREDITS_OPERATION,
    p_description: description.slice(0, 120),
  });
  if (res.ok) {
    const row = Array.isArray(res.json) ? res.json[0] : null;
    return { ok: true, remaining: row?.remaining_balance };
  }
  if (res.message.includes("INSUFFICIENT_AI_CREDITS")) {
    return {
      ok: false,
      status: 402,
      error:
        "Not enough SiteSurveyor credits for this generation. Top up in Billing, then try again.",
    };
  }
  // Fail closed: never run a paid model call we could not bill.
  console.error(`[portfolio-ai] credit charge failed: ${res.status} ${res.message}`);
  return {
    ok: false,
    status: 503,
    error: "Credit accounting is unavailable. Please retry in a moment.",
  };
}

async function refund(
  workspaceId: string,
  userId: string,
  operationId: string,
  reason: string,
): Promise<void> {
  const res = await rpc("refund_workspace_ai_credits", {
    p_workspace_id: workspaceId,
    p_user_id: userId,
    p_operation_id: operationId,
    p_reason: reason.slice(0, 120),
  });
  if (!res.ok) {
    console.error(`[portfolio-ai] refund failed for ${operationId}: ${res.status} ${res.message}`);
  }
}

// ── Prompt + output shape ──────────────────────────────────────────────────
const SYSTEM_PROMPT = [
  "You are the portfolio studio editor for SiteSurveyor, a marketplace for",
  "surveying and geomatics professionals. The user has ALREADY filled in a",
  "portfolio — your job is to IMPROVE that existing draft, not write from",
  "scratch. Preserve every fact the user wrote (name, years, location, real",
  "projects, real credentials); NEVER invent employers, certifications,",
  "clients or metrics. Where a field is filled and decent, polish the wording",
  "lightly and keep their voice; where it is thin or empty, strengthen or fill",
  "it using only what their draft and brief imply. Confident, specific,",
  "client-focused. No clichés, no emoji, no first person. British/International",
  "English.",
  "",
  "Reply with a SINGLE JSON object and NOTHING else — no markdown, no prose,",
  "no wrapper key. The object MUST have EXACTLY these keys (do not rename or",
  "add keys):",
  "{",
  '  "title": string,               // professional headline, <= 80 chars',
  '  "bio": string,                 // 150-300 chars, what they do, proof, edge',
  '  "skills": string[],            // 5-12 searchable skills, <= 40 chars each',
  '  "certifications": string[],    // 0-8 credentials, <= 40 chars each',
  '  "availability": "Available" | "Busy" | "Available Soon",',
  '  "rate": number | null,         // suggested numeric rate, or null if unclear',
  '  "showcase": [                  // 0-6 project ideas drawn from their brief',
  '    { "title": string, "year": string, "description": string }',
  "  ]",
  "}",
  "CURRENT PROFILE is the user's own draft — improve it in place. BRIEF is what",
  "they want emphasised. Showcase entries must be projects their bio/brief",
  "actually imply; generic framings are fine, fake specifics are not.",
].join("\n");

const MAX_BRIEF_CHARS = 2_000;

interface PortfolioDraft {
  title: string;
  bio: string;
  skills: string[];
  certifications: string[];
  availability: string;
  rate: number | null;
  showcase: { title: string; year: string; description: string }[];
}

const cap = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** First present value among alias keys. */
function pick(r: Record<string, unknown>, ...names: string[]): unknown {
  for (const n of names) if (r[n] !== undefined && r[n] !== null) return r[n];
  return undefined;
}

/** String-array field that may arrive as strings or {area|name|title} objects. */
function capStringField(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => {
      if (typeof v === "string") return cap(v, maxLen);
      if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        return cap(o.area ?? o.name ?? o.title ?? o.skill ?? "", maxLen);
      }
      return "";
    })
    .filter(Boolean)
    .slice(0, maxItems);
}

function sanitizeDraft(raw: unknown): PortfolioDraft | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  let r = raw as Record<string, unknown>;
  // Models sometimes wrap the schema in a single top-level key.
  const keys = Object.keys(r);
  if (keys.length === 1 && r[keys[0]] && typeof r[keys[0]] === "object") {
    r = r[keys[0]] as Record<string, unknown>;
  }
  // Smaller models drift from the requested schema — accept the common aliases.
  const bio = cap(pick(r, "bio", "summary", "about", "valueProposition"), 800);
  const title = cap(pick(r, "title", "headline", "role"), 80);
  if (!bio && !title) return null;
  const availability = ["Available", "Busy", "Available Soon"].includes(
    String(r.availability),
  )
    ? String(r.availability)
    : "Available";
  const rate =
    typeof r.rate === "number" && Number.isFinite(r.rate)
      ? Math.max(0, Math.round(r.rate * 100) / 100)
      : null;
  const rawShowcase = pick(r, "showcase", "keyProjects", "projects", "highlights", "notable_projects", "notableProjects");
  const showcase = Array.isArray(rawShowcase)
    ? rawShowcase
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const it = item as Record<string, unknown>;
          const title = cap(it.title, 80);
          if (!title) return null;
          return {
            title,
            year: cap(it.year, 4),
            description: cap(it.description, 240),
          };
        })
        .filter((x): x is { title: string; year: string; description: string } => x !== null)
        .slice(0, 6)
    : [];
  return {
    title,
    bio,
    skills: capStringField(pick(r, "skills", "expertise", "technologies", "specialisations", "tech_stack"), 12, 40),
    certifications: capStringField(
      pick(r, "certifications", "credentials", "certs"),
      8,
      40,
    ),
    availability,
    rate,
    showcase,
  };
}

async function callMistral(
  brief: string,
  current: Record<string, unknown>,
  model: string,
): Promise<PortfolioDraft | null> {
  const res = await fetch(PROVIDER_ENDPOINTS.mistral, {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: {
      Authorization: `Bearer ${MISTRAL_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: false,
      temperature: 0.7,
      max_tokens: 2_048,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content:
            `THE USER'S EXISTING PROFILE — improve this, do not replace it (JSON):\n${JSON.stringify(current).slice(0, 3_000)}\n\n` +
            `BRIEF (what the user wants the portfolio to emphasise):\n${brief}`,
        },
      ],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Mistral error ${res.status}: ${detail.slice(0, 300) || "no response"}`,
    );
  }
  const payload = (await res.json()) as {
    choices?: { message?: { content?: unknown } }[];
  };
  // Mistral returns content as a list of typed parts (thinking/text), not a string.
  const text = messageContentToText(payload.choices?.[0]?.message?.content).trim();
  if (!text) return null;
  try {
    return sanitizeDraft(JSON.parse(text));
  } catch {
    // Some models wrap JSON in fences despite json_object mode.
    const fenced = text.match(/\{[\s\S]*\}/);
    if (!fenced) return null;
    try {
      return sanitizeDraft(JSON.parse(fenced[0]));
    } catch {
      return null;
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return json(405, { error: "POST only." });
  }
  if (!MISTRAL_API_KEY) {
    return json(503, {
      error: "The Mistral model is not configured on this server (MISTRAL_API_KEY).",
    });
  }

  let body: {
    workspace_id?: unknown;
    brief?: unknown;
    current?: unknown;
    request_id?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body." });
  }

  const user = await authenticate(req);
  if (!user) return json(401, { error: "Sign in to use the portfolio studio." });

  const brief =
    typeof body.brief === "string" ? body.brief.trim().slice(0, MAX_BRIEF_CHARS) : "";
  const current =
    body.current && typeof body.current === "object"
      ? (body.current as Record<string, unknown>)
      : {};
  const rawRequestId =
    typeof body.request_id === "string" ? body.request_id.trim() : "";
  const requestId = /^[A-Za-z0-9_-]{8,160}$/.test(rawRequestId)
    ? rawRequestId
    : crypto.randomUUID();

  // Resolve the workspace the same way ai-chat does: honour the requested one
  // only for an active member, else fall back to the account default.
  const rawWorkspaceId =
    typeof body.workspace_id === "string" ? body.workspace_id.trim() : "";
  const requestedWorkspaceId = /^[0-9a-f-]{36}$/i.test(rawWorkspaceId)
    ? rawWorkspaceId
    : undefined;
  let workspaceId: string | null = null;
  if (requestedWorkspaceId) {
    const memberRes = await rest<{ workspace_id: string }[]>(
      "GET",
      `workspace_members?user_id=eq.${user.id}&workspace_id=eq.${requestedWorkspaceId}&status=eq.active&select=workspace_id&limit=1`,
    );
    if (memberRes.ok && memberRes.json?.[0]?.workspace_id) {
      workspaceId = requestedWorkspaceId;
    }
  }
  if (!workspaceId) {
    const profileRes = await rest<{ default_workspace_id: string | null }[]>(
      "GET",
      `profiles?id=eq.${user.id}&select=default_workspace_id`,
    );
    workspaceId = profileRes.json?.[0]?.default_workspace_id ?? null;
    if (!workspaceId) {
      const memberRes = await rest<{ workspace_id: string }[]>(
        "GET",
        `workspace_members?user_id=eq.${user.id}&status=eq.active&select=workspace_id&order=created_at.asc&limit=1`,
      );
      workspaceId = memberRes.json?.[0]?.workspace_id ?? null;
    }
  }
  if (!workspaceId) {
    return json(400, { error: "No workspace found for this account." });
  }

  // Bill before the model runs.
  const operationId = await operationIdFor(requestId, brief);
  const charged = await charge(
    workspaceId,
    user.id,
    operationId,
    `Portfolio draft: ${brief.slice(0, 80) || "(no brief)"}`,
  );
  if (!charged.ok) return json(charged.status ?? 503, { error: charged.error });

  // Non-reasoning Mistral model: reasoning models can burn the whole token
  // budget on thinking and return no answer at all.
  const model = resolveModel(undefined, "simple", MISTRAL_GENERATION_MODELS);
  try {
    const draft = await callMistral(brief, current, model);
    if (!draft) {
      await refund(workspaceId, user.id, operationId, "Model returned no usable draft.");
      return json(502, { error: "The model returned an unusable draft. Credits refunded." });
    }
    return json(200, {
      portfolio: draft,
      model,
      remaining_balance: charged.remaining ?? null,
    });
  } catch (err) {
    await refund(workspaceId, user.id, operationId, (err as Error).message);
    return json(502, {
      error: `Portfolio generation failed. Credits refunded. (${(err as Error).message})`,
    });
  }
});

import { supabase } from "../supabase/client.ts";
import { generateLocalId } from "../localDb/utils.ts";

const SUPABASE_URL =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "";
const SUPABASE_KEY =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ??
  (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ??
  "";

/** One project idea the model drafted for the showcase gallery. */
export interface PortfolioShowcaseSuggestion {
  title: string;
  year: string;
  description: string;
}

/** Structured portfolio draft returned by the Mistral portfolio studio. */
export interface PortfolioDraft {
  title: string;
  bio: string;
  skills: string[];
  certifications: string[];
  availability: string;
  rate: number | null;
  showcase: PortfolioShowcaseSuggestion[];
}

export interface PortfolioAiResult {
  portfolio: PortfolioDraft;
  model: string;
  remaining_balance: number | null;
}

export interface GeneratePortfolioInput {
  workspaceId: string;
  /** Free-text guidance: what the user wants the portfolio to emphasise. */
  brief: string;
  /** Current form values, so the model improves rather than invents. */
  current: Record<string, unknown>;
}

/**
 * Calls the `portfolio-ai` Edge Function, which bills the workspace's
 * SiteSurveyor credits (operation `ai.portfolio`) before running Mistral and
 * refunds on failure. A 402 means the balance is too low — the thrown error
 * carries the server's message so the UI can show it verbatim.
 */
export async function generatePortfolioDraft(
  input: GeneratePortfolioInput,
): Promise<PortfolioAiResult> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sign in to use the portfolio studio.");

  const res = await fetch(`${SUPABASE_URL}/functions/v1/portfolio-ai`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(SUPABASE_KEY ? { apikey: SUPABASE_KEY } : {}),
    },
    body: JSON.stringify({
      workspace_id: input.workspaceId,
      brief: input.brief,
      current: input.current,
      // Idempotency key: a retried request re-uses the same ledger row.
      request_id: generateLocalId(),
    }),
  });

  const payload = (await res.json().catch(() => null)) as
    | { error?: string; portfolio?: PortfolioDraft; model?: string; remaining_balance?: number | null }
    | null;
  if (!res.ok || !payload?.portfolio) {
    throw new Error(
      payload?.error ?? `Portfolio generation failed (${res.status}).`,
    );
  }
  return {
    portfolio: payload.portfolio,
    model: payload.model ?? "mistral-medium-latest",
    remaining_balance: payload.remaining_balance ?? null,
  };
}

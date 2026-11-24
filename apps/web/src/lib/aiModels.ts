/**
 * Selectable SiteSurveyor AI models for the workspace assistant.
 *
 * This list mirrors the server allowlist in
 * `supabase/functions/_shared/models.ts` — the server is the hard boundary:
 * any id not allowlisted there silently falls back to the default model, and
 * every turn is charged against the workspace's SiteSurveyor credits before
 * the model is called (402 when the balance is empty).
 */
export interface AiModelOption {
  id: string;
  label: string;
  provider: "nvidia-nim" | "mistral";
  /** Short billing note shown in the picker tooltip. */
  note: string;
}

export const AI_MODEL_OPTIONS: readonly AiModelOption[] = [
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    label: "Nemotron 3 Ultra",
    provider: "nvidia-nim",
    note: "Default · free tier",
  },
  {
    id: "mistral-large-latest",
    label: "Mistral Large",
    provider: "mistral",
    note: "Billed in SiteSurveyor credits",
  },
  {
    id: "mistral-medium-latest",
    label: "Mistral Medium",
    provider: "mistral",
    note: "Faster · billed in SiteSurveyor credits",
  },
];

export const DEFAULT_AI_MODEL: string = AI_MODEL_OPTIONS[0].id;

export function aiModelLabel(id: string): string {
  return AI_MODEL_OPTIONS.find((m) => m.id === id)?.label ?? id;
}

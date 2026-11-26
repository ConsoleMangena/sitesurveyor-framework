/**
 * "Getting started" checklist for the Home dashboard.
 *
 * Completion is data-driven — a step counts as done when the workspace's real
 * data shows the action happened (a project exists, an asset is registered,
 * credits were bought, …) — plus any manual check-offs the user made, which
 * are persisted in public.workspace_onboarding. The pure helpers here are
 * unit-tested; the card and dashboards only wire data in.
 */

export type OnboardingStepId =
  | "create_project"
  | "add_asset"
  | "create_quote"
  | "queue_survey"
  | "top_up_credits"
  | "invite_teammate";

export interface OnboardingStep {
  id: OnboardingStepId;
  label: string;
  description: string;
  /** Workspace view the "Go" button navigates to. */
  view: string;
}

/** Steps every account sees. */
export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: "create_project",
    label: "Create your first project",
    description: "Quotes, files, schedules and Earth Observation surveys all hang off a project.",
    view: "projects",
  },
  {
    id: "add_asset",
    label: "Register an asset",
    description: "Equipment with a status and calibration date feeds the readiness KPI.",
    view: "assets",
  },
  {
    id: "create_quote",
    label: "Send a quote",
    description: "Draft a quote for the project — acceptance turns it into an invoice.",
    view: "quotes",
  },
  {
    id: "queue_survey",
    label: "Queue an Earth Observation survey",
    description: "From the project, queue a satellite run and read the results in the workbench.",
    view: "satellite",
  },
  {
    id: "top_up_credits",
    label: "Top up AI credits",
    description: "Surveys and the AI assistant spend credits — check the balance in Billing & Payments.",
    view: "billing",
  },
];

/** Extra step only shown to business accounts (they can invite the crew). */
export const ONBOARDING_BUSINESS_EXTRA: OnboardingStep = {
  id: "invite_teammate",
  label: "Invite a teammate",
  description: "Crew members get their own sign-in and appear in Team and Dispatch.",
  view: "team",
};

/** Steps for an account type. */
export function stepsForAccount(isBusiness: boolean): OnboardingStep[] {
  return isBusiness ? [...ONBOARDING_STEPS, ONBOARDING_BUSINESS_EXTRA] : ONBOARDING_STEPS;
}

/** Live workspace numbers the checklist is computed from. */
export interface OnboardingStats {
  projects: number;
  assets: number;
  quotes: number;
  surveys: number;
  credits: number | null;
  members: number;
}

/** True when the workspace's real data shows the step's action happened. */
export function isStepDoneByData(
  stepId: OnboardingStepId,
  stats: OnboardingStats,
): boolean {
  switch (stepId) {
    case "create_project":
      return stats.projects > 0;
    case "add_asset":
      return stats.assets > 0;
    case "create_quote":
      return stats.quotes > 0;
    case "queue_survey":
      return stats.surveys > 0;
    case "top_up_credits":
      return stats.credits !== null && stats.credits > 0;
    case "invite_teammate":
      return stats.members > 1;
    default:
      return false;
  }
}

/** A step is done when the data shows it or the user checked it off manually. */
export function isStepDone(
  stepId: OnboardingStepId,
  stats: OnboardingStats,
  manualCompleted: readonly string[],
): boolean {
  return manualCompleted.includes(stepId) || isStepDoneByData(stepId, stats);
}

export interface OnboardingProgress {
  total: number;
  done: number;
  percent: number;
  allDone: boolean;
}

export function summarizeOnboarding(
  steps: readonly OnboardingStep[],
  stats: OnboardingStats,
  manualCompleted: readonly string[],
): OnboardingProgress {
  const done = steps.filter((step) => isStepDone(step.id, stats, manualCompleted)).length;
  const total = steps.length;
  return {
    total,
    done,
    percent: total === 0 ? 100 : Math.round((done / total) * 100),
    allDone: total > 0 && done === total,
  };
}

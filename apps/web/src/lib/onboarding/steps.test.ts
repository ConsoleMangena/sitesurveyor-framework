import { describe, expect, it } from "vitest";

import {
  ONBOARDING_BUSINESS_EXTRA,
  ONBOARDING_STEPS,
  isStepDone,
  isStepDoneByData,
  stepsForAccount,
  summarizeOnboarding,
  type OnboardingStats,
} from "./steps.ts";

const empty: OnboardingStats = {
  projects: 0,
  assets: 0,
  quotes: 0,
  surveys: 0,
  credits: null,
  members: 1,
};

describe("onboarding steps", () => {
  it("gives personal accounts the five core steps, business one extra", () => {
    expect(stepsForAccount(false).map((s) => s.id)).toEqual(ONBOARDING_STEPS.map((s) => s.id));
    const business = stepsForAccount(true);
    expect(business).toHaveLength(ONBOARDING_STEPS.length + 1);
    expect(business[business.length - 1].id).toBe(ONBOARDING_BUSINESS_EXTRA.id);
    // unique ids and views
    const ids = business.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const step of business) expect(step.view).toBeTruthy();
  });

  it("detects each step from live workspace data", () => {
    expect(isStepDoneByData("create_project", { ...empty, projects: 1 })).toBe(true);
    expect(isStepDoneByData("add_asset", { ...empty, assets: 2 })).toBe(true);
    expect(isStepDoneByData("create_quote", { ...empty, quotes: 1 })).toBe(true);
    expect(isStepDoneByData("queue_survey", { ...empty, surveys: 3 })).toBe(true);
    expect(isStepDoneByData("top_up_credits", { ...empty, credits: 50 })).toBe(true);
    expect(isStepDoneByData("invite_teammate", { ...empty, members: 3 })).toBe(true);
    // zero credits is not "topped up"; null means unknown → not done
    expect(isStepDoneByData("top_up_credits", { ...empty, credits: 0 })).toBe(false);
    expect(isStepDoneByData("top_up_credits", empty)).toBe(false);
    expect(isStepDoneByData("invite_teammate", empty)).toBe(false);
  });

  it("treats manual check-offs as done even without data", () => {
    expect(isStepDone("create_project", empty, ["create_project"])).toBe(true);
    expect(isStepDone("create_project", empty, [])).toBe(false);
    // data wins on its own too
    expect(isStepDone("create_project", { ...empty, projects: 1 }, [])).toBe(true);
  });

  it("summarizes progress and all-done", () => {
    const steps = stepsForAccount(false);
    const stats: OnboardingStats = { ...empty, projects: 1, assets: 1, quotes: 0, surveys: 0, credits: 10, members: 1 };
    const progress = summarizeOnboarding(steps, stats, []);
    expect(progress.total).toBe(5);
    expect(progress.done).toBe(3);
    expect(progress.percent).toBe(60);
    expect(progress.allDone).toBe(false);

    const all = summarizeOnboarding(steps, { projects: 1, assets: 1, quotes: 1, surveys: 1, credits: 5, members: 1 }, []);
    expect(all.allDone).toBe(true);
    expect(all.percent).toBe(100);
  });
});

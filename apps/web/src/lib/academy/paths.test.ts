import { describe, expect, it } from "vitest";

import {
  isCourseUnlocked,
  learningStreak,
  lockedReason,
  nextRecommendedCourse,
  orderCourses,
  passedCourseIds,
  summarizeMyLearning,
  trackProgress,
  type PathCourse,
} from "./paths.ts";

const courses: PathCourse[] = [
  { id: "a", track: "foundations", title: "Foundations", sort: 1 },
  { id: "b", track: "work", title: "Projects", sort: 2, prerequisiteId: "a" },
  { id: "c", track: "work", title: "Earth Observation", sort: 3, prerequisiteId: "b" },
  { id: "d", track: "work", title: "Marketplace", sort: 4, prerequisiteId: "c" },
];

describe("orderCourses", () => {
  it("orders by track, then sort, then id", () => {
    const shuffled = [courses[3], courses[1], courses[0], courses[2]];
    expect(orderCourses(shuffled).map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("passedCourseIds", () => {
  it("keeps only passing rows for known courses", () => {
    const rows = [
      { lesson_id: "a", quiz_score: 100 },
      { lesson_id: "b", quiz_score: 40 }, // below pass mark
      { lesson_id: "ghost", quiz_score: 100 }, // not a course anymore
    ];
    expect([...passedCourseIds(rows, courses)]).toEqual(["a"]);
  });
});

describe("isCourseUnlocked / lockedReason", () => {
  it("unlocks courses without a prerequisite", () => {
    expect(isCourseUnlocked(courses[0], new Set())).toBe(true);
    expect(lockedReason(courses[0], courses, new Set())).toBeNull();
  });

  it("locks a course until its prerequisite is passed", () => {
    expect(isCourseUnlocked(courses[2], new Set(["a", "b"]))).toBe(true);
    expect(isCourseUnlocked(courses[2], new Set(["a"]))).toBe(false);
    expect(lockedReason(courses[2], courses, new Set(["a"]))).toBe(
      "Locked — pass “Projects” first",
    );
  });
});

describe("nextRecommendedCourse", () => {
  it("returns the first unlocked, unpassed course in path order", () => {
    expect(nextRecommendedCourse(courses, new Set(["a", "b"]))?.id).toBe("c");
    expect(nextRecommendedCourse(courses, new Set())?.id).toBe("a");
  });

  it("returns null when everything is passed", () => {
    expect(nextRecommendedCourse(courses, new Set(["a", "b", "c", "d"]))).toBeNull();
  });
});

describe("trackProgress", () => {
  it("summarizes completion per track", () => {
    const progress = trackProgress(courses, new Set(["a", "b", "c"]));
    expect(progress).toEqual([
      { track: "foundations", total: 1, passed: 1, percent: 100 },
      { track: "work", total: 3, passed: 2, percent: 67 },
    ]);
  });
});

describe("learningStreak", () => {
  const today = new Date("2026-12-05T10:00:00Z");

  it("counts consecutive days ending today", () => {
    const streak = learningStreak(
      ["2026-12-05T09:00:00Z", "2026-12-04T09:00:00Z", "2026-12-02T09:00:00Z"],
      today,
    );
    expect(streak.current).toBe(2); // 05 and 04; the 02 is not consecutive
    expect(streak.lastActive).toBe("2026-12-05");
  });

  it("still counts when only yesterday had activity", () => {
    const streak = learningStreak(["2026-12-04T09:00:00Z", "2026-12-03T09:00:00Z"], today);
    expect(streak.current).toBe(2);
  });

  it("reports zero when the streak is stale", () => {
    const streak = learningStreak(["2026-11-30T09:00:00Z"], today);
    expect(streak.current).toBe(0);
    expect(streak.lastActive).toBe("2026-11-30");
  });

  it("handles no activity", () => {
    expect(learningStreak([], today)).toEqual({ current: 0, lastActive: null });
  });
});

describe("summarizeMyLearning", () => {
  it("builds the My learning view model", () => {
    const rows = [
      { lesson_id: "a", quiz_score: 100, attempts: 1, completed_at: "2026-12-05T09:00:00Z" },
      { lesson_id: "b", quiz_score: 100, attempts: 2, completed_at: "2026-12-04T09:00:00Z" },
    ];
    const summary = summarizeMyLearning(courses, rows, new Date("2026-12-05T10:00:00Z"));
    expect(summary.total).toBe(4);
    expect(summary.passed).toBe(2);
    expect(summary.percent).toBe(50);
    expect(summary.streak.current).toBe(2);
    expect(summary.nextCourse?.id).toBe("c");
    expect(summary.tracks.map((t) => t.track)).toEqual(["foundations", "work"]);
  });
});

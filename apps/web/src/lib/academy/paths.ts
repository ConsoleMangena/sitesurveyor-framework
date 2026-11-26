/**
 * Learning paths for the Academy.
 *
 * A course may declare a prerequisite (academy_courses.prerequisite_id). A
 * course is unlocked once the prerequisite's quiz is passed; everything is
 * derived from the published course list plus the learner's own progress
 * rows, so these helpers are pure and unit-tested. Tracks order courses by
 * their admin-defined `sort`, which turns a flat track into a curriculum.
 */

import type { AcademyProgressRow } from "./curriculum.ts";
import { isPassingScore } from "./curriculum.ts";

/** Minimal structural shape the path logic needs (DB course rows fit). */
export interface PathCourse {
  id: string;
  track: string;
  title?: string;
  sort?: number;
  prerequisiteId?: string | null;
}

/** Courses ordered the way a learner should take them: track, then sort, then id. */
export function orderCourses(courses: readonly PathCourse[]): PathCourse[] {
  return [...courses].sort((a, b) => {
    if (a.track !== b.track) return a.track < b.track ? -1 : 1;
    return (a.sort ?? 0) - (b.sort ?? 0) || (a.id < b.id ? -1 : 1);
  });
}

/** Ids of the courses the learner has passed (score >= pass mark). */
export function passedCourseIds(
  rows: readonly Pick<AcademyProgressRow, "lesson_id" | "quiz_score">[],
  courses: readonly PathCourse[],
): Set<string> {
  const known = new Set(courses.map((c) => c.id));
  return new Set(
    rows
      .filter((row) => known.has(row.lesson_id) && isPassingScore(row.quiz_score))
      .map((row) => row.lesson_id),
  );
}

/** True when the course has no prerequisite or the prerequisite is passed. */
export function isCourseUnlocked(
  course: PathCourse,
  passedIds: ReadonlySet<string>,
): boolean {
  return !course.prerequisiteId || passedIds.has(course.prerequisiteId);
}

/** Human-readable lock reason, or null when the course is open. */
export function lockedReason(
  course: PathCourse,
  courses: readonly PathCourse[],
  passedIds: ReadonlySet<string>,
): string | null {
  if (!course.prerequisiteId || passedIds.has(course.prerequisiteId)) return null;
  const prereq = courses.find((c) => c.id === course.prerequisiteId);
  return `Locked — pass “${prereq?.title ?? course.prerequisiteId}” first`;
}

export interface TrackProgress {
  track: string;
  total: number;
  passed: number;
  percent: number;
}

/** Per-track completion for the "My learning" panel. */
export function trackProgress(
  courses: readonly PathCourse[],
  passedIds: ReadonlySet<string>,
): TrackProgress[] {
  const byTrack = new Map<string, PathCourse[]>();
  for (const course of courses) {
    const list = byTrack.get(course.track) ?? [];
    list.push(course);
    byTrack.set(course.track, list);
  }
  return [...byTrack.entries()].map(([track, list]) => {
    const passed = list.filter((c) => passedIds.has(c.id)).length;
    return {
      track,
      total: list.length,
      passed,
      percent: list.length === 0 ? 0 : Math.round((passed / list.length) * 100),
    };
  });
}

/**
 * The next course to take: the first unlocked, unpassed course in path order.
 * Returns null when the curriculum is complete (or empty).
 */
export function nextRecommendedCourse(
  courses: readonly PathCourse[],
  passedIds: ReadonlySet<string>,
): PathCourse | null {
  for (const course of orderCourses(courses)) {
    if (!passedIds.has(course.id) && isCourseUnlocked(course, passedIds)) return course;
  }
  return null;
}

export interface LearningStreak {
  /** Consecutive days (ending today or yesterday) with at least one pass. */
  current: number;
  /** ISO date of the most recent pass, or null when nothing was passed yet. */
  lastActive: string | null;
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * Streak of days with at least one quiz pass. Days with a pass are counted
 * back from today; a streak only counts if today or yesterday had activity,
 * so an abandoned streak does not linger as "current".
 */
export function learningStreak(
  completedAts: readonly string[],
  today: Date = new Date(),
): LearningStreak {
  if (completedAts.length === 0) return { current: 0, lastActive: null };
  const days = new Set(completedAts.map((iso) => dayKey(new Date(iso).toISOString())));
  const lastActive = [...days].sort().slice(-1)[0] ?? null;

  const todayKey = dayKey(today.toISOString());
  const yesterday = new Date(today.getTime() - 86_400_000);
  const yesterdayKey = dayKey(yesterday.toISOString());
  if (!days.has(todayKey) && !days.has(yesterdayKey)) return { current: 0, lastActive };

  let current = 0;
  let cursor = days.has(todayKey) ? today : yesterday;
  while (days.has(dayKey(cursor.toISOString()))) {
    current += 1;
    cursor = new Date(cursor.getTime() - 86_400_000);
  }
  return { current, lastActive };
}

export interface MyLearningSummary {
  total: number;
  passed: number;
  percent: number;
  streak: LearningStreak;
  nextCourse: PathCourse | null;
  tracks: TrackProgress[];
}

/** View model for the signed-in "My learning" panel on /academy. */
export function summarizeMyLearning(
  courses: readonly PathCourse[],
  rows: readonly AcademyProgressRow[],
  today?: Date,
): MyLearningSummary {
  const passedIds = passedCourseIds(rows, courses);
  const total = courses.length;
  const passed = passedIds.size;
  return {
    total,
    passed,
    percent: total === 0 ? 0 : Math.round((passed / total) * 100),
    streak: learningStreak(
      rows.filter((r) => isPassingScore(r.quiz_score)).map((r) => r.completed_at),
      today,
    ),
    nextCourse: nextRecommendedCourse(courses, passedIds),
    tracks: trackProgress(courses, passedIds),
  };
}

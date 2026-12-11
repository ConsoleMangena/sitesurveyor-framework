import { getCurrentUser } from "../auth/session.ts";
import { supabase } from "../supabase/client.ts";
import type { Json } from "../supabase/types.ts";
import type {
  AcademyLesson,
  CourseBlock,
  CourseResource,
  CourseSubmodule,
  QuizQuestion,
} from "../academy/curriculum.ts";

/**
 * Academy course content (public.academy_courses).
 *
 * Rows are public when `published` is true — that is what /academy renders for
 * everyone, including anonymous visitors. Only platform admins can insert,
 * update or delete (RLS + `public.is_platform_admin()`), so every mutating
 * call here expects an admin session. There is no built-in seed curriculum:
 * courses exist only once an admin creates and publishes them, and the public
 * page shows an empty state until then.
 */

export interface AcademyCourseRow extends AcademyLesson {
  published: boolean;
  sort: number;
  level: string;
  tags: string[];
  videoUrl: string | null;
  videoTitle: string;
  blocks: CourseBlock[];
  resources: CourseResource[];
  submodules: CourseSubmodule[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AcademyCourseInput {
  id: string;
  title: string;
  track: string;
  minutes: number;
  summary: string;
  steps: string[];
  quiz: QuizQuestion[];
  published: boolean;
  sort: number;
  level: string;
  tags: string[];
  videoUrl: string | null;
  videoTitle: string;
  blocks: CourseBlock[];
  resources: CourseResource[];
  submodules: CourseSubmodule[];
  prerequisiteId?: string | null;
}

export interface AdminAcademyCertificateRow {
  certificate_no: string;
  holder_email: string | null;
  holder_name: string | null;
  issued_at: string;
  lessons_completed: number;
  final_score: number;
  progress_lessons: number;
  user_id: string;
}

export interface AdminAcademyStats {
  courses: number;
  courses_published: number;
  courses_draft: number;
  learners: number;
  certificates_issued: number;
}

const COURSE_COLUMNS =
  "id, title, track, minutes, summary, steps, quiz, published, sort, level, tags, video_url, video_title, blocks, resources, submodules, prerequisite_id, created_by, created_at, updated_at";

function toCourseRow(row: {
  id: string;
  title: string;
  track: string;
  minutes: number;
  summary: string;
  steps: unknown;
  quiz: unknown;
  published: boolean;
  sort: number;
  level?: string;
  tags?: unknown;
  video_url?: string | null;
  video_title?: string;
  blocks?: unknown;
  resources?: unknown;
  submodules?: unknown;
  prerequisite_id?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}): AcademyCourseRow {
  return {
    id: row.id,
    title: row.title,
    track: row.track,
    minutes: row.minutes,
    summary: row.summary,
    steps: Array.isArray(row.steps) ? (row.steps as string[]) : [],
    quiz: Array.isArray(row.quiz) ? (row.quiz as QuizQuestion[]) : [],
    published: row.published,
    sort: row.sort,
    level: row.level ?? "beginner",
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    videoUrl: row.video_url ?? null,
    videoTitle: row.video_title ?? "",
    blocks: Array.isArray(row.blocks) ? (row.blocks as CourseBlock[]) : [],
    resources: Array.isArray(row.resources) ? (row.resources as CourseResource[]) : [],
    submodules: Array.isArray(row.submodules)
      ? (row.submodules as Partial<CourseSubmodule>[]).map((sm) => ({
          id: sm.id ?? "",
          title: sm.title ?? "",
          summary: sm.summary ?? undefined,
          blocks: Array.isArray(sm.blocks) ? (sm.blocks as CourseBlock[]) : [],
          quiz: Array.isArray(sm.quiz) ? (sm.quiz as QuizQuestion[]) : [],
        }))
      : [],
    prerequisiteId: row.prerequisite_id ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Every published course, in admin-defined display order. Public — no session needed. */
export async function listPublishedAcademyCourses(): Promise<AcademyLesson[]> {
  const { data, error } = await supabase
    .from("academy_courses")
    .select(COURSE_COLUMNS)
    .eq("published", true)
    .order("sort", { ascending: true })
    .order("title", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row) => toCourseRow(row));
}

/** All courses including drafts — platform admins only (RLS enforces it). */
export async function listAllAcademyCourses(): Promise<AcademyCourseRow[]> {
  const { data, error } = await supabase
    .from("academy_courses")
    .select(COURSE_COLUMNS)
    .order("sort", { ascending: true })
    .order("title", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row) => toCourseRow(row));
}

/** Creates or updates a course. The id is the primary key and cannot change on update. */
export async function upsertAcademyCourse(
  input: AcademyCourseInput,
): Promise<AcademyCourseRow> {
  const user = await getCurrentUser();
  const base = {
    title: input.title,
    track: input.track,
    minutes: input.minutes,
    summary: input.summary,
    steps: input.steps as unknown as NonNullable<Json>,
    quiz: input.quiz as unknown as NonNullable<Json>,
    published: input.published,
    sort: input.sort,
    level: input.level,
    tags: input.tags as unknown as NonNullable<Json>,
    video_url: input.videoUrl,
    video_title: input.videoTitle,
    blocks: input.blocks as unknown as NonNullable<Json>,
    resources: input.resources as unknown as NonNullable<Json>,
    submodules: input.submodules as unknown as NonNullable<Json>,
    prerequisite_id: input.prerequisiteId ?? null,
  };
  const { data, error } = await supabase
    .from("academy_courses")
    .upsert(
      { id: input.id, ...base, ...(user ? { created_by: user.id } : {}) },
      { onConflict: "id" },
    )
    .select(COURSE_COLUMNS)
    .single();
  if (error) throw error;
  return toCourseRow(data);
}

export async function deleteAcademyCourse(id: string): Promise<void> {
  const { error } = await supabase.from("academy_courses").delete().eq("id", id);
  if (error) throw error;
}

/** Every issued certificate with the holder's identity — platform admins only. */
export async function adminListAcademyCertificates(): Promise<AdminAcademyCertificateRow[]> {
  const { data, error } = await supabase.rpc("admin_academy_certificates");
  if (error) throw error;
  return (data ?? []) as AdminAcademyCertificateRow[];
}

/** Headline Academy numbers for the admin overview — platform admins only. */
export async function adminAcademyStats(): Promise<AdminAcademyStats> {
  const { data, error } = await supabase.rpc("admin_academy_stats");
  if (error) throw error;
  return data as unknown as AdminAcademyStats;
}

/** Revokes a user's certificate — platform admins only (RLS delete policy). */
export async function revokeAcademyCertificate(userId: string): Promise<void> {
  const { error } = await supabase
    .from("academy_certificates")
    .delete()
    .eq("user_id", userId);
  if (error) throw error;
}

/** Wipes a user's lesson progress so they can retake the Academy — platform admins only. */
export async function resetAcademyProgress(userId: string): Promise<void> {
  const { error } = await supabase
    .from("academy_progress")
    .delete()
    .eq("user_id", userId);
  if (error) throw error;
}

/* ── Learner analytics (admin) ─────────────────────────────────────────── */

export interface AdminAcademyCourseAnalytics {
  id: string;
  title: string;
  track: string;
  published: boolean;
  learners: number;
  passes: number;
  avg_attempts: number | null;
  max_attempts: number;
  last_activity: string | null;
}

export interface AdminAcademyTrackAnalytics {
  track: string;
  courses: number;
  started: number;
  completed: number;
  drop_off: number;
}

export interface AdminAcademyAnalytics {
  totals: {
    learners: number;
    certificates: number;
    avg_attempts: number | null;
    active_7d: number;
    active_30d: number;
  };
  courses: AdminAcademyCourseAnalytics[];
  tracks: AdminAcademyTrackAnalytics[];
}

/**
 * Per-course learner stats, headline totals and per-track drop-off for the
 * admin Academy panel — platform admins only (the RPC enforces it).
 */
export async function adminAcademyAnalytics(): Promise<AdminAcademyAnalytics> {
  const { data, error } = await supabase.rpc("admin_academy_analytics");
  if (error) throw error;
  return data as unknown as AdminAcademyAnalytics;
}

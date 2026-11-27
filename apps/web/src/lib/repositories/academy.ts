import { getCurrentUser } from "../auth/session.ts";
import { supabase } from "../supabase/client.ts";
import {
  newCertificateNo,
  type AcademyProgressRow,
} from "../academy/curriculum.ts";

/**
 * SiteSurveyor Academy persistence.
 *
 * Two tables (see supabase/migrations/20261128000000_academy_progress.sql):
 * `academy_progress` keeps one row per passed lesson per user, and
 * `academy_certificates` holds the single certificate a user can earn. Both
 * are RLS-scoped to the signed-in user, so the client talks to them directly.
 */

export type { AcademyProgressRow } from "../academy/curriculum.ts";

export interface AcademyCertificateRow {
  certificate_no: string;
  issued_at: string;
  lessons_completed: number;
  final_score: number;
}

async function requireUserId(): Promise<string> {
  const user = await getCurrentUser();
  if (!user) throw new Error("You must be signed in to use the Academy.");
  return user.id;
}

export async function fetchAcademyProgress(): Promise<AcademyProgressRow[]> {
  const userId = await requireUserId();
  const { data, error } = await supabase
    .from("academy_progress")
    .select("lesson_id, quiz_score, attempts, completed_at, points")
    .eq("user_id", userId);
  if (error) throw error;
  return (data ?? []) as AcademyProgressRow[];
}

/**
 * Records a quiz attempt for a lesson. The row is created on the first pass
 * and then keeps the best score with an incremented attempt count, so retakes
 * can never lower a result.
 */
export async function saveAcademyQuizResult(
  lessonId: string,
  score: number,
): Promise<AcademyProgressRow> {
  const userId = await requireUserId();
  const { data: existing, error: readError } = await supabase
    .from("academy_progress")
    .select("lesson_id, quiz_score, attempts, completed_at, points")
    .eq("user_id", userId)
    .eq("lesson_id", lessonId)
    .maybeSingle();
  if (readError) throw readError;

  if (existing) {
    const { data, error } = await supabase
      .from("academy_progress")
      .update({
        quiz_score: Math.max(existing.quiz_score, score),
        attempts: existing.attempts + 1,
      })
      .eq("user_id", userId)
      .eq("lesson_id", lessonId)
      .select("lesson_id, quiz_score, attempts, completed_at, points")
      .single();
    if (error) throw error;
    return data as AcademyProgressRow;
  }

  const { data, error } = await supabase
    .from("academy_progress")
    .insert({ user_id: userId, lesson_id: lessonId, quiz_score: score, attempts: 1 })
    .select("lesson_id, quiz_score, attempts, completed_at, points")
    .single();
  if (error) throw error;
  return data as AcademyProgressRow;
}

/**
 * Awards reading points for one finished course page. The page row is created
 * on first finish and never re-awarded: the caller passes the page key and the
 * row is only written when it does not exist yet, so points cannot be farmed
 * by clicking "next" repeatedly.
 */
export async function savePagePoints(pageKey: string, points: number): Promise<AcademyProgressRow> {
  const userId = await requireUserId();
  const { data: existing, error: readError } = await supabase
    .from("academy_progress")
    .select("lesson_id, quiz_score, attempts, completed_at, points")
    .eq("user_id", userId)
    .eq("lesson_id", pageKey)
    .maybeSingle();
  if (readError) throw readError;
  if (existing) return existing as AcademyProgressRow;

  const { data, error } = await supabase
    .from("academy_progress")
    .insert({ user_id: userId, lesson_id: pageKey, quiz_score: 0, attempts: 0, points })
    .select("lesson_id, quiz_score, attempts, completed_at, points")
    .single();
  if (error) throw error;
  return data as AcademyProgressRow;
}

export async function fetchAcademyCertificate(): Promise<AcademyCertificateRow | null> {
  const userId = await requireUserId();
  const { data, error } = await supabase
    .from("academy_certificates")
    .select("certificate_no, issued_at, lessons_completed, final_score")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as AcademyCertificateRow | null) ?? null;
}

/**
 * Issues the one certificate a user can earn. The number is generated client
 * side; on the (astronomically rare) unique conflict a fresh number is tried
 * once. The insert is idempotent from the UI's side: the page only calls this
 * when no certificate row exists yet.
 */
export async function issueAcademyCertificate(
  lessonsCompleted: number,
  finalScoreValue: number,
): Promise<AcademyCertificateRow> {
  const userId = await requireUserId();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await supabase
      .from("academy_certificates")
      .insert({
        user_id: userId,
        certificate_no: newCertificateNo(),
        lessons_completed: lessonsCompleted,
        final_score: finalScoreValue,
      })
      .select("certificate_no, issued_at, lessons_completed, final_score")
      .single();
    if (!error) return data as AcademyCertificateRow;
    // 23505 = unique_violation on certificate_no: retry once with a new number.
    if (error.code !== "23505") throw error;
  }
  throw new Error("Could not issue a certificate number. Please try again.");
}

import { useCallback, useState, type ReactNode } from "react";
import {
  Award,
  BarChart3,
  GraduationCap,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  TrendingUp,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import ErrorNotice from "@/components/errors/ErrorNotice";
import { DashboardHeader } from "@/components/dashboard/DashboardShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDialog } from "@/components/templates/ConfirmDialog";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import {
  adminAcademyAnalytics,
  adminAcademyStats,
  adminListAcademyCertificates,
  deleteAcademyCourse,
  listAllAcademyCourses,
  resetAcademyProgress,
  revokeAcademyCertificate,
  upsertAcademyCourse,
  type AcademyCourseInput,
  type AcademyCourseRow,
  type AdminAcademyAnalytics,
  type AdminAcademyCertificateRow,
  type AdminAcademyStats,
} from "../../lib/repositories/academyCourses";
import AdminAcademyCourseEditor from "./AdminAcademyCourseEditor";

interface AdminAcademyPageProps {
  isPlatformAdmin: boolean;
}

function StatTile({ label, value, icon }: { label: string; value: ReactNode; icon: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3">
      <span className="text-muted-foreground">{icon}</span>
      <span>
        <span className="block text-lg font-semibold tabular-nums leading-tight">{value}</span>
        <span className="block text-xs text-muted-foreground">{label}</span>
      </span>
    </div>
  );
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
  } catch {
    return iso;
  }
}

export default function AdminAcademyPage({ isPlatformAdmin }: AdminAcademyPageProps) {
  const [courses, setCourses] = useState<AcademyCourseRow[]>([]);
  const [certificates, setCertificates] = useState<AdminAcademyCertificateRow[]>([]);
  const [stats, setStats] = useState<AdminAcademyStats | null>(null);
  const [analytics, setAnalytics] = useState<AdminAcademyAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // "list" shows the courses/certificates tabs; "editor" swaps in the full-page
  // course editor (creating a new course or editing `editing`).
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AcademyCourseRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<AcademyCourseRow | null>(null);
  const [revoking, setRevoking] = useState<AdminAcademyCertificateRow | null>(null);
  const [resetting, setResetting] = useState<AdminAcademyCertificateRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!isPlatformAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [courseRows, certificateRows, statsJson] = await Promise.all([
        listAllAcademyCourses(),
        adminListAcademyCertificates(),
        adminAcademyStats(),
      ]);
      setCourses(courseRows);
      setCertificates(certificateRows);
      setStats(statsJson);
      // Analytics are additive: a failure here must not take the page down.
      try {
        setAnalytics(await adminAcademyAnalytics());
      } catch {
        setAnalytics(null);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load the Academy.");
    } finally {
      setLoading(false);
    }
  }, [isPlatformAdmin]);

  useAsyncAction(load, [load]);

  if (!isPlatformAdmin) return null;

  const run = async (action: () => Promise<void>, successMessage: string) => {
    setBusy(true);
    try {
      await action();
      await load();
      toast.success(successMessage);
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "The action failed. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openEditor = (row: AcademyCourseRow | null) => {
    setEditing(row);
    setEditorOpen(true);
  };

  const saveCourse = async (input: AcademyCourseInput): Promise<void> => {
    setSaving(true);
    try {
      const ok = await run(async () => {
        await upsertAcademyCourse(input);
      }, `${input.title} saved.`);
      if (ok) setEditorOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const removeCourse = async (row: AcademyCourseRow): Promise<void> => {
    const ok = await run(async () => {
      await deleteAcademyCourse(row.id);
    }, `“${row.title}” deleted.`);
    if (ok) {
      setDeleting(null);
      if (editing?.id === row.id) setEditorOpen(false);
    }
  };

  const togglePublished = (row: AcademyCourseRow, published: boolean) => {
    void run(
      async () => {
        await upsertAcademyCourse({
          id: row.id,
          title: row.title,
          track: row.track,
          minutes: row.minutes,
          summary: row.summary,
          steps: row.steps,
          quiz: row.quiz,
          published,
          sort: row.sort,
          level: row.level,
          tags: row.tags,
          videoUrl: row.videoUrl,
          videoTitle: row.videoTitle,
          blocks: row.blocks,
          resources: row.resources,
          submodules: row.submodules,
          prerequisiteId: row.prerequisiteId ?? null,
        });
      },
      published ? `“${row.title}” is now published.` : `“${row.title}” is now a draft.`,
    );
  };

  if (editorOpen) {
    return (
      <>
        <AdminAcademyCourseEditor
          initial={editing}
          allCourses={courses}
          saving={saving}
          deleting={busy}
          onCancel={() => setEditorOpen(false)}
          onSave={saveCourse}
          onDelete={editing ? () => void removeCourse(editing) : undefined}
        />
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(next) => {
            if (!next && !busy) setDeleting(null);
          }}
          title={`Delete “${deleting?.title ?? ""}”?`}
          description="The course disappears from the admin panel and (if published) from /academy. Existing progress rows keep their lesson id but no longer count toward completion. This cannot be undone."
          confirmText="Delete course"
          destructive
          loading={busy}
          onConfirm={() => {
            if (deleting) void removeCourse(deleting);
          }}
        />
      </>
    );
  }

  return (
    <div className="space-y-5">
      <DashboardHeader
        title="Academy"
        subtitle="Create and publish the hands-on courses on the public Academy page — modules with their own content and quizzes — and oversee issued certificates."
        badge={<Badge variant="secondary">Platform admin</Badge>}
        meta={`${courses.length} courses · ${certificates.length} certificates`}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load()}
            disabled={loading}
            className="gap-2"
          >
            {loading ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
            Refresh
          </Button>
        }
      />

      {stats ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label="Courses" value={stats.courses} icon={<GraduationCap className="size-5" aria-hidden="true" />} />
          <StatTile
            label="Published / drafts"
            value={`${stats.courses_published} / ${stats.courses_draft}`}
            icon={<Award className="size-5" aria-hidden="true" />}
          />
          <StatTile label="Learners" value={stats.learners} icon={<Users className="size-5" aria-hidden="true" />} />
          <StatTile label="Certificates issued" value={stats.certificates_issued} icon={<Award className="size-5" aria-hidden="true" />} />
          <StatTile
            label="Avg. final score"
            value={
              certificates.length > 0
                ? `${Math.round(certificates.reduce((sum, c) => sum + c.final_score, 0) / certificates.length)}%`
                : "—"
            }
            icon={<GraduationCap className="size-5" aria-hidden="true" />}
          />
        </div>
      ) : null}

      {error ? <ErrorNotice>{error}</ErrorNotice> : null}

      {loading && courses.length === 0 ? (
        <div className="space-y-3" role="status" aria-label="Loading the Academy">
          <Skeleton className="h-10 w-full max-w-xl" />
          <Skeleton className="h-72 w-full" />
        </div>
      ) : (
        <Tabs defaultValue="courses" className="gap-5">
          <TabsList className="h-auto w-full justify-start gap-1 overflow-x-auto sm:w-fit">
            <TabsTrigger value="courses">Courses ({courses.length})</TabsTrigger>
            <TabsTrigger value="certificates">Certificates ({certificates.length})</TabsTrigger>
            <TabsTrigger value="analytics">
              <BarChart3 className="mr-1 inline size-3.5" aria-hidden="true" />
              Analytics
            </TabsTrigger>
          </TabsList>

          <TabsContent value="analytics" className="space-y-4">
            {analytics ? (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  <StatTile label="Learners" value={analytics.totals.learners} icon={<Users className="size-5" aria-hidden="true" />} />
                  <StatTile label="Active last 7 days" value={analytics.totals.active_7d} icon={<TrendingUp className="size-5" aria-hidden="true" />} />
                  <StatTile label="Active last 30 days" value={analytics.totals.active_30d} icon={<TrendingUp className="size-5" aria-hidden="true" />} />
                  <StatTile
                    label="Avg. attempts per pass"
                    value={analytics.totals.avg_attempts ?? "—"}
                    icon={<BarChart3 className="size-5" aria-hidden="true" />}
                  />
                  <StatTile label="Certificates" value={analytics.totals.certificates} icon={<Award className="size-5" aria-hidden="true" />} />
                </div>

                <div className="rounded-lg border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Course</TableHead>
                        <TableHead>Track</TableHead>
                        <TableHead className="text-right">Learners</TableHead>
                        <TableHead className="text-right">Passes</TableHead>
                        <TableHead className="text-right">Pass rate</TableHead>
                        <TableHead className="text-right">Avg. attempts</TableHead>
                        <TableHead className="text-right">Max attempts</TableHead>
                        <TableHead className="text-right">Last activity</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {analytics.courses.map((row) => (
                        <TableRow key={row.id}>
                          <TableCell className="font-medium">
                            {row.title}
                            {!row.published ? <Badge variant="outline" className="ml-2 text-[10px]">draft</Badge> : null}
                          </TableCell>
                          <TableCell className="capitalize text-muted-foreground">{row.track.replace(/[-_]+/g, " ")}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.learners}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.passes}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {row.learners === 0 ? "—" : `${Math.round((row.passes / row.learners) * 100)}%`}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{row.avg_attempts ?? "—"}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.max_attempts}</TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground">
                            {row.last_activity ? formatDate(row.last_activity) : "—"}
                          </TableCell>
                        </TableRow>
                      ))}
                      {analytics.courses.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={8} className="py-6 text-center text-sm text-muted-foreground">
                            No courses yet.
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </TableBody>
                  </Table>
                </div>

                <div className="rounded-lg border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Track (learning path)</TableHead>
                        <TableHead className="text-right">Courses</TableHead>
                        <TableHead className="text-right">Learners started</TableHead>
                        <TableHead className="text-right">Completed track</TableHead>
                        <TableHead className="text-right">Dropped off</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {analytics.tracks.map((row) => (
                        <TableRow key={row.track}>
                          <TableCell className="font-medium capitalize">{row.track.replace(/[-_]+/g, " ")}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.courses}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.started}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.completed}</TableCell>
                          <TableCell className="text-right tabular-nums text-warning">{row.drop_off}</TableCell>
                        </TableRow>
                      ))}
                      {analytics.tracks.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center text-sm text-muted-foreground">
                            No published courses yet.
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </TableBody>
                  </Table>
                </div>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                Learner analytics are unavailable — the <code>admin_academy_analytics()</code> function is
                not deployed yet. Push migration <code>20261203000000_academy_paths_analytics.sql</code>.
              </p>
            )}
          </TabsContent>

          <TabsContent value="courses" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="max-w-[70ch] text-sm leading-relaxed text-muted-foreground">
                Only platform admins can create, edit or publish courses. Published courses appear
                on /academy for everyone; progress rows key off the course id, so never reuse a
                deleted id.
              </p>
              <Button size="sm" className="gap-2" onClick={() => openEditor(null)}>
                <Plus className="size-4" aria-hidden="true" /> New course
              </Button>
            </div>
            <section aria-label="Academy courses" className="divide-y rounded-lg border px-5 py-0">
              {courses.map((course) => (
                <div
                  key={course.id}
                  className="flex flex-col gap-3 py-4 first:pt-4 last:pb-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{course.title}</h3>
                      <Badge variant={course.published ? "success" : "outline"}>
                        {course.published ? "Published" : "Draft"}
                      </Badge>
                      <Badge variant="secondary" className="capitalize">{course.level}</Badge>
                      <Badge variant="outline">{course.track}</Badge>
                    </div>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      {course.id} · order {course.sort} · {course.minutes} min · {course.quiz.length} questions
                      {course.videoUrl ? " · video" : ""}
                      {course.blocks.length > 0 ? ` · ${course.blocks.length} blocks` : ""}
                      {course.submodules.length > 0 ? ` · ${course.submodules.length} submodules` : ""}
                    </p>
                    {course.summary ? (
                      <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{course.summary}</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Label htmlFor={`publish-${course.id}`} className="text-xs text-muted-foreground">
                      Published
                    </Label>
                    <Switch
                      id={`publish-${course.id}`}
                      checked={course.published}
                      onCheckedChange={(checked) => togglePublished(course, checked)}
                      disabled={busy}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-2"
                      onClick={() => openEditor(course)}
                    >
                      <Pencil aria-hidden="true" /> Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="gap-2 text-destructive"
                      onClick={() => setDeleting(course)}
                      disabled={busy}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ))}
              {courses.length === 0 ? (
                <p className="py-6 text-sm text-muted-foreground">
                  No courses yet — create and publish the first one to start the Academy.
                </p>
              ) : null}
            </section>
          </TabsContent>

          <TabsContent value="certificates" className="space-y-3">
            <p className="max-w-[70ch] text-sm leading-relaxed text-muted-foreground">
              Every certificate issued through the Academy, with its holder. Revoking removes the
              certificate (the learner can earn it again by retaking); resetting wipes their lesson
              progress without touching the certificate.
            </p>
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Certificate №</TableHead>
                    <TableHead>Holder</TableHead>
                    <TableHead>Issued</TableHead>
                    <TableHead className="text-right">Lessons</TableHead>
                    <TableHead className="text-right">Final score</TableHead>
                    <TableHead className="text-right">Progress rows</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {certificates.map((cert) => (
                    <TableRow key={cert.certificate_no}>
                      <TableCell className="font-mono text-xs tabular-nums">{cert.certificate_no}</TableCell>
                      <TableCell>
                        <span className="block text-sm font-medium">
                          {cert.holder_name?.trim() || "—"}
                        </span>
                        <span className="block text-xs text-muted-foreground">{cert.holder_email ?? cert.user_id}</span>
                      </TableCell>
                      <TableCell className="text-sm tabular-nums">{formatDate(cert.issued_at)}</TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{cert.lessons_completed}</TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{cert.final_score}%</TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{cert.progress_lessons}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1.5 text-xs"
                            onClick={() => setResetting(cert)}
                            disabled={busy}
                          >
                            <RotateCcw className="size-3.5" aria-hidden="true" /> Reset progress
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1.5 text-xs text-destructive"
                            onClick={() => setRevoking(cert)}
                            disabled={busy}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" /> Revoke
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {certificates.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="py-6 text-center text-sm text-muted-foreground">
                        No certificates issued yet.
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </TabsContent>
        </Tabs>
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next && !busy) setDeleting(null);
        }}
        title={`Delete “${deleting?.title ?? ""}”?`}
        description="The course disappears from the admin panel and (if published) from /academy. Existing progress rows keep their lesson id but no longer count toward completion. This cannot be undone."
        confirmText="Delete course"
        destructive
        loading={busy}
        onConfirm={() => {
          if (deleting) void removeCourse(deleting);
        }}
      />

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(next) => {
          if (!next && !busy) setRevoking(null);
        }}
        title={`Revoke ${revoking?.certificate_no ?? ""}?`}
        description={`The certificate issued to ${revoking?.holder_email ?? "this user"} is removed. Their quiz progress is kept, so finishing the curriculum re-issues a certificate. The public verification view will report it as not found.`}
        confirmText="Revoke certificate"
        destructive
        loading={busy}
        onConfirm={() => {
          if (!revoking) return;
          void run(async () => {
            await revokeAcademyCertificate(revoking.user_id);
          }, `Certificate ${revoking.certificate_no} revoked.`).then((ok) => {
            if (ok) setRevoking(null);
          });
        }}
      />

      <ConfirmDialog
        open={resetting !== null}
        onOpenChange={(next) => {
          if (!next && !busy) setResetting(null);
        }}
        title={`Reset progress for ${resetting?.holder_email ?? "this user"}?`}
        description="All their Academy quiz rows are deleted, so they start the curriculum from zero. Any certificate they already hold is kept."
        confirmText="Reset progress"
        loading={busy}
        onConfirm={() => {
          if (!resetting) return;
          void run(async () => {
            await resetAcademyProgress(resetting.user_id);
          }, `Progress reset for ${resetting.holder_email ?? resetting.user_id}.`).then((ok) => {
            if (ok) setResetting(null);
          });
        }}
      />
    </div>
  );
}

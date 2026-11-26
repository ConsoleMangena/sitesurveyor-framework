import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ArrowRight, GraduationCap, Trophy } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";
import { DashboardCard } from "@/components/dashboard/DashboardCard.tsx";
import { PanelMeta } from "@/components/dashboard/DashboardShell.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/utils.ts";

import {
  isAcademyComplete,
  summarizeProgress,
  type AcademyProgressSummary,
} from "../../lib/academy/curriculum.ts";
import {
  fetchAcademyCertificate,
  fetchAcademyProgress,
} from "../../lib/repositories/academy.ts";
import { listPublishedAcademyCourses } from "../../lib/repositories/academyCourses.ts";

type AcademyCardState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "loaded"; summary: AcademyProgressSummary; certified: boolean };

/**
 * Home-dashboard entry to the SiteSurveyor Academy (public at /academy, linked
 * from the top bar like the market): shows the learner's progress — or their
 * certificate — and jumps there. The fetch is deliberately non-blocking: a
 * failure here must never break Home, and signed-out visitors still get the
 * card, since the Academy lessons are public.
 */
export default function AcademyCard() {
  const [state, setState] = useState<AcademyCardState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    // Deferred so the effect body never calls setState synchronously
    // (react-hooks/set-state-in-effect).
    const timer = window.setTimeout(() => {
      Promise.all([
        fetchAcademyProgress(),
        fetchAcademyCertificate(),
        // Published courses from the DB (admin-created; may legitimately be empty).
        listPublishedAcademyCourses().catch(() => []),
      ])
        .then(([rows, certificate, courses]) => {
          if (!active) return;
          const summary = summarizeProgress(rows, courses);
          setState({
            status: "loaded",
            summary,
            certified: certificate !== null || isAcademyComplete(rows, courses),
          });
        })
        .catch(() => {
          if (active) setState({ status: "error" });
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  const summary = state.status === "loaded" ? state.summary : null;
  const certified = state.status === "loaded" && state.certified;

  return (
    <DashboardCard
      title="SiteSurveyor Academy"
      icon={<GraduationCap />}
      titleAction={
        state.status === "loaded" ? (
          <PanelMeta>{certified ? "Certified" : `${summary?.percent ?? 0}%`}</PanelMeta>
        ) : undefined
      }
      footer={
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
        >
          <Link to="/academy">
            {certified ? "View certificate" : summary && summary.completed > 0 ? "Continue learning" : "Start learning"}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
        </Button>
      }
    >
      {state.status === "loading" ? (
        <Skeleton className="h-10 w-full" />
      ) : state.status === "error" ? (
        <p className="text-sm text-muted-foreground">
          Hands-on courses that empower you to master SiteSurveyor's modern tools — earn a certificate in the Academy.
        </p>
      ) : certified ? (
        <p className="flex items-center gap-2 text-sm text-foreground">
          <Trophy className="size-4 shrink-0 text-primary" aria-hidden="true" />
          Curriculum complete — your certificate is in the Academy.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            {summary && summary.total === 0
              ? "No courses published yet — hands-on modules on SiteSurveyor's modern tools are on the way. Check back soon."
              : summary && summary.completed > 0
                ? `${summary.completed} of ${summary.total} courses passed — finish the rest to earn your verifiable certificate.`
                : "Bite-size modules on SiteSurveyor's modern tools — a quiz each, and a verifiable certificate at the end."}
          </p>
          <div
            role="progressbar"
            aria-valuenow={summary?.percent ?? 0}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Academy progress"
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn("h-full rounded-full bg-primary")}
              style={{ width: `${summary?.percent ?? 0}%` }}
            />
          </div>
        </div>
      )}
    </DashboardCard>
  );
}

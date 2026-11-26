import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { Coins, MapPin, Satellite, ShieldCheck } from "lucide-react";

import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { usePublicMeta } from "../../hooks/usePublicMeta.ts";
import {
  getSharedSurveyRunDetail,
  type SharedSurveyRunDetail,
} from "../../lib/repositories/satelliteSurveys.ts";

/** SHA-256 of the canonical result payload, shown so anyone can verify the page
 *  still serves the exact run that was shared. */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The public, read-only view of one shared Earth Observation run, at /survey/:token.
 * No sign-in: the run's share token is the capability, and the database only lets
 * anonymous readers see runs that carry one. A SHA-256 fingerprint of the result
 * payload is printed so the page can be verified against the shared run.
 */
export default function PublicSurveyPage() {
  const { token = "" } = useParams();
  const [state, setState] = useState<
    { status: "loading" } | { status: "error"; message: string } | { status: "ready"; detail: SharedSurveyRunDetail; fingerprint: string }
  >({ status: "loading" });

  usePublicMeta("/survey", {
    title: "Shared survey result — SiteSurveyor",
    description: "A read-only, verifiable view of one SiteSurveyor Earth Observation survey run, shared by its workspace.",
  });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void (async () => {
      try {
        const detail = await getSharedSurveyRunDetail(token);
        if (!active) return;
        if (!detail) {
          setState({ status: "error", message: "This shared survey link is invalid or has been revoked." });
          return;
        }
        const { run, targets } = detail;
        const canonical = JSON.stringify({
          id: run.id,
          createdAt: run.createdAt,
          completedAt: run.completedAt,
          latitude: run.latitude,
          longitude: run.longitude,
          halfDeg: run.halfDeg,
          categories: run.categories,
          result: run.result,
          targets: targets.map((target) => ({
            id: target.id,
            category: target.category,
            rank: target.rank,
            latitude: target.latitude,
            longitude: target.longitude,
            score: target.score,
          })),
        });
        const fingerprint = await sha256Hex(canonical);
        if (!active) return;
        setState({ status: "ready", detail, fingerprint });
      } catch (err) {
        if (!active) return;
        setState({
          status: "error",
          message: err instanceof Error ? err.message : "The shared survey could not be loaded.",
        });
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  const detail = state.status === "ready" ? state.detail : null;
  const run = detail?.run ?? null;
  const scores = useMemo(() => run?.result?.scores ?? [], [run]);

  return (
    <PublicPage section="Shared survey">
      <PublicSection>
        <div className="mx-auto w-full max-w-3xl">
          <div className="flex items-center gap-2 text-primary">
            <Satellite className="size-5" aria-hidden="true" />
            <span className="text-xs font-bold uppercase tracking-[0.2em]">SiteSurveyor · Earth Observation</span>
          </div>

          {state.status === "loading" ? (
            <p role="status" className="mt-6 text-sm text-muted-foreground">Loading the shared survey…</p>
          ) : state.status === "error" ? (
            <div className="mt-6 rounded-lg border border-destructive/30 bg-destructive/10 p-4">
              <h1 className="text-lg font-semibold text-foreground">Survey not available</h1>
              <p className="mt-1 text-sm text-muted-foreground">{state.message}</p>
              <p className="mt-3 text-sm">
                <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
                  Back to SiteSurveyor
                </Link>
              </p>
            </div>
          ) : run && detail ? (
            <article className="mt-6 space-y-6">
              <header>
                <h1 className="text-2xl font-semibold text-foreground">{run.clientName}</h1>
                {run.address ? <p className="mt-1 text-sm text-muted-foreground">{run.address}</p> : null}
                <p className="mt-2 text-xs text-muted-foreground">
                  Queued {fmtDate(run.createdAt)}
                  {run.completedAt ? ` · completed ${fmtDate(run.completedAt)}` : ""}
                  {" · "}status <span className="font-medium text-foreground">{run.status}</span>
                </p>
              </header>

              <section className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-border p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Centre</span>
                  <span className="mt-0.5 block font-mono text-xs tabular-nums text-foreground">
                    {run.latitude.toFixed(5)}, {run.longitude.toFixed(5)}
                  </span>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Extent (half-side)</span>
                  <span className="mt-0.5 block font-mono text-xs tabular-nums text-foreground">±{run.halfDeg}°</span>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Ground covered</span>
                  <span className="mt-0.5 block font-mono text-xs tabular-nums text-foreground">
                    {run.surfaceAreaKm2 !== null ? `${Number(run.surfaceAreaKm2).toFixed(2)} km²` : "—"}
                  </span>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Survey types</span>
                  <span className="mt-0.5 block text-xs text-foreground">{run.categories.join(", ") || "—"}</span>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Coordinate system</span>
                  <span className="mt-0.5 block font-mono text-xs text-foreground">{run.result?.target?.crs ?? "—"}</span>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Credits charged</span>
                  <span className="mt-0.5 flex items-center gap-1 font-mono text-xs tabular-nums text-foreground">
                    <Coins className="size-3 text-primary" aria-hidden="true" />
                    {run.quotedCredits !== null ? run.quotedCredits.toLocaleString() : "—"}
                  </span>
                </div>
              </section>

              {run.result?.summary ? (
                <p className="rounded-lg border-l-2 border-primary bg-muted/40 p-3 text-sm leading-relaxed text-foreground">
                  {run.result.summary}
                </p>
              ) : null}

              {scores.length > 0 ? (
                <section>
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Scores</h2>
                  <table className="mt-2 w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs uppercase tracking-wide text-muted-foreground">
                        <th className="py-1.5 pr-2 font-medium">Category</th>
                        <th className="py-1.5 pr-2 text-right font-medium">Score /100</th>
                        <th className="py-1.5 font-medium">Class</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scores.map((score) => (
                        <tr key={score.category} className="border-b border-border/60 last:border-0">
                          <td className="py-1.5 pr-2 text-foreground">{score.label}</td>
                          <td className="py-1.5 pr-2 text-right tabular-nums text-foreground">
                            {score.score === null ? "—" : score.score}
                          </td>
                          <td className="py-1.5 text-muted-foreground">{score.klass ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ) : null}

              {detail.targets.length > 0 ? (
                <section>
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
                    Detected targets ({detail.targets.length})
                  </h2>
                  <ul className="mt-2 space-y-1">
                    {detail.targets.slice(0, 50).map((target) => (
                      <li key={target.id} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs">
                        <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="font-medium text-foreground">
                          #{target.rank} {target.category}
                        </span>
                        <span className="font-mono tabular-nums text-muted-foreground">
                          {target.latitude.toFixed(5)}, {target.longitude.toFixed(5)}
                        </span>
                        {target.score !== null ? (
                          <span className="ml-auto font-mono tabular-nums text-muted-foreground">
                            {Number(target.score).toFixed(3)}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {detail.targets.length > 50 ? (
                    <p className="mt-1 text-xs text-muted-foreground">Showing the top 50 of {detail.targets.length} targets.</p>
                  ) : null}
                </section>
              ) : null}

              <section className="rounded-lg border border-border bg-muted/30 p-3">
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
                  Verifiable fingerprint
                </h2>
                <p className="mt-1 break-all font-mono text-[11px] leading-relaxed text-muted-foreground">
                  SHA-256 {state.status === "ready" ? state.fingerprint : "…"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Hash of the run id, timestamps, area, categories, full result and targets — recompute it
                  from the workspace to prove this page still serves the shared run.
                </p>
                {detail.deliverableKinds.length > 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Deliverables published with this run: {detail.deliverableKinds.join(", ")}
                  </p>
                ) : null}
              </section>

              <p className="text-xs text-muted-foreground">
                Shared read-only via SiteSurveyor.{" "}
                <Link to="/" className="font-medium text-primary underline-offset-4 hover:underline">
                  sitesurveyor.africa
                </Link>
              </p>
            </article>
          ) : null}
        </div>
      </PublicSection>
    </PublicPage>
  );
}

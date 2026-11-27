import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";

import { ArrowLeft, BookOpen, Download, ExternalLink } from "lucide-react";

import { Button } from "@/components/ui/button.tsx";
import { PublicHero } from "../../components/shared/PublicHero.tsx";
import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { usePublicMeta } from "../../hooks/usePublicMeta.ts";
import {
  youtubeEmbedUrl,
  type AcademyLesson,
  type CourseResource,
} from "../../lib/academy/curriculum.ts";
import { listPublishedAcademyCourses } from "../../lib/repositories/academyCourses.ts";
import { breadcrumbJsonLd } from "../../lib/seo/meta.ts";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg)(\?.*)?$/i;
const PDF_EXT = /\.pdf(\?.*)?$/i;

/**
 * Full-page reader for an Academy resource — /academy/resource/:courseId/:resourceIndex.
 * The course page links here so every resource (paper, tool, external doc) is
 * read on its own page with its cover picture, not crammed inline.
 */
export default function AcademyResourcePage() {
  const { courseId, resourceIndex } = useParams<{
    courseId: string;
    resourceIndex: string;
  }>();
  const [courses, setCourses] = useState<AcademyLesson[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listPublishedAcademyCourses()
      .then((rows) => {
        if (!cancelled) setCourses(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load the course.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const course = courses?.find((c) => c.id === courseId) ?? null;
  const index = Number.parseInt(resourceIndex ?? "", 10);
  const resource: CourseResource | null =
    course && Number.isInteger(index) ? (course.resources?.[index] ?? null) : null;

  usePublicMeta("/academy", {
    jsonLd: (origin) =>
      breadcrumbJsonLd(origin, [
        { name: "Home", path: "/" },
        { name: "Academy", path: "/academy" },
        ...(course ? [{ name: course.title, path: `/academy#${course.id}` }] : []),
        ...(resource ? [{ name: resource.label || resource.url, path: `/academy/resource/${courseId}/${index}` }] : []),
      ]),
  });

  const label = resource ? resource.label || resource.url : "Resource";
  const url = resource?.url ?? "";
  const isPdf = PDF_EXT.test(url);
  const isImage = IMAGE_EXT.test(url);
  const youtube = youtubeEmbedUrl(url);

  return (
    <PublicPage section="Academy">
      <PublicHero
        id="academy-resource-heading"
        title={label}
        description={
          resource?.description ??
          (course
            ? `Resource from “${course.title}” — read it here in full, with the picture that goes with it.`
            : "Academy resource.")
        }
        image="receiver"
      />
      <PublicSection>
        <div className="mx-auto flex max-w-3xl flex-col gap-6">
          <div>
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <a href={course ? `/academy#${course.id}` : "/academy"}>
                <ArrowLeft className="size-4" aria-hidden="true" /> Back to {course ? course.title : "Academy"}
              </a>
            </Button>
          </div>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {!courses && !error ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
          {courses && !resource ? (
            <p className="text-sm text-muted-foreground">
              This resource could not be found. It may have been removed from the course.
            </p>
          ) : null}

          {resource ? (
            <article className="flex flex-col gap-5">
              {resource.imageUrl ? (
                <figure className="overflow-hidden rounded-xl border border-border bg-muted">
                  <img
                    src={resource.imageUrl}
                    alt={label}
                    className="aspect-[16/9] w-full object-cover"
                  />
                </figure>
              ) : null}

              {isPdf ? (
                <div className="flex flex-col gap-3">
                  <object
                    data={url}
                    type="application/pdf"
                    className="h-[80vh] w-full rounded-xl border border-border bg-card"
                    aria-label={label}
                  >
                    <p className="p-4 text-sm text-muted-foreground">
                      Your browser cannot display this PDF inline.{" "}
                      <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                        Open the PDF
                      </a>{" "}
                      instead.
                    </p>
                  </object>
                  <div>
                    <Button asChild size="sm" className="gap-1.5">
                      <a href={url} target="_blank" rel="noopener noreferrer">
                        <Download className="size-4" aria-hidden="true" /> Download / open PDF
                      </a>
                    </Button>
                  </div>
                </div>
              ) : isImage ? (
                <img
                  src={url}
                  alt={label}
                  className="w-full rounded-xl border border-border"
                />
              ) : youtube ? (
                <div className="aspect-video w-full overflow-hidden rounded-xl border border-border bg-black">
                  <iframe
                    src={youtube}
                    title={label}
                    className="size-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                  />
                </div>
              ) : (
                <div className="flex flex-col items-start gap-3 rounded-xl border border-border bg-card p-6">
                  <p className="text-sm text-muted-foreground">
                    This resource opens on its own site — it is linked below so the full page stays readable here.
                  </p>
                  <Button asChild className="gap-1.5">
                    <a href={url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="size-4" aria-hidden="true" /> Open “{label}”
                    </a>
                  </Button>
                  <code className="break-all rounded bg-muted px-2 py-1 text-xs text-muted-foreground">{url}</code>
                </div>
              )}
            </article>
          ) : null}

          {course && (course.resources?.length ?? 0) > 1 ? (
            <nav className="flex flex-col gap-2 border-t border-border pt-5">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <BookOpen className="size-3" aria-hidden="true" /> More resources in this course
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {(course.resources ?? []).map((other, otherIndex) =>
                  otherIndex === index ? null : (
                    <a
                      key={otherIndex}
                      href={`/academy/resource/${encodeURIComponent(course.id)}/${otherIndex}`}
                      className="flex items-center gap-2 rounded-lg border border-border bg-card p-2.5 text-sm transition-colors hover:border-primary/50 hover:bg-accent"
                    >
                      {other.imageUrl ? (
                        <img
                          src={other.imageUrl}
                          alt=""
                          loading="lazy"
                          className="size-10 shrink-0 rounded-md border border-border object-cover"
                        />
                      ) : null}
                      <span className="min-w-0 truncate font-medium text-primary">
                        {other.label || other.url}
                      </span>
                    </a>
                  ),
                )}
              </div>
            </nav>
          ) : null}
        </div>
      </PublicSection>
    </PublicPage>
  );
}

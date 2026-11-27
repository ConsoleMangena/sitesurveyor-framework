import { useState, type ReactNode } from "react";

import { BookOpen, ChevronDown, ExternalLink, Link2, PlayCircle } from "lucide-react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.tsx";

import {
  youtubeEmbedUrl,
  type CourseBlock,
  type CourseResource,
  submoduleProgressKey,
  type CourseSubmodule,
} from "../../lib/academy/curriculum.ts";
import { cn } from "@/lib/utils.ts";

/**
 * Renders the rich body of an Academy course: hero video, structured content
 * blocks and resource links. Shared by the public /academy lesson view and the
 * admin editor's live preview, so what the admin sees is what learners get.
 */

function VideoEmbed({ url, title }: { url: string; title?: string }) {
  const embed = youtubeEmbedUrl(url);
  if (embed) {
    return (
      <figure className="overflow-hidden rounded-lg border bg-black">
        {title ? (
          <figcaption className="border-b bg-card px-3 py-2 text-xs font-medium text-foreground">
            {title}
          </figcaption>
        ) : null}
        <div className="aspect-video w-full">
          <iframe
            src={embed}
            title={title || "Course video"}
            className="size-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
        </div>
      </figure>
    );
  }
  // Non-YouTube URL: render as a prominent link card instead of an iframe.
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center gap-2 rounded-lg border border-info/40 bg-info/10 px-3 py-2.5 text-sm text-info hover:bg-info/20"
    >
      <PlayCircle className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{title || url}</span>
      <ExternalLink className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}

const CALLOUT_STYLES: Record<string, string> = {
  info: "border-info/40 bg-info/10 text-info",
  warning: "border-warning/40 bg-warning/10 text-warning",
  success: "border-success/40 bg-success/10 text-success",
};

export function CourseBlocks({ blocks }: { blocks: CourseBlock[] }) {
  if (blocks.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {blocks.map((block, index) => {
        switch (block.type) {
          case "heading":
            return (
              <h4 key={index} className="pt-1 text-sm font-semibold text-foreground">
                {block.text}
              </h4>
            );
          case "paragraph":
            return (
              <p key={index} className="text-sm leading-relaxed text-foreground">
                {block.text}
              </p>
            );
          case "list":
            return (
              <ul key={index} className="list-disc space-y-1 pl-5 text-sm leading-snug text-foreground">
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{item}</li>
                ))}
              </ul>
            );
          case "video":
            return <VideoEmbed key={index} url={block.url} title={block.title} />;
          case "image":
            return (
              <figure key={index} className="overflow-hidden rounded-lg border">
                <img src={block.url} alt={block.caption || "Course image"} className="w-full" loading="lazy" />
                {block.caption ? (
                  <figcaption className="bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
                    {block.caption}
                  </figcaption>
                ) : null}
              </figure>
            );
          case "callout":
            return (
              <p
                key={index}
                className={cn(
                  "rounded-md border px-3 py-2 text-sm leading-snug",
                  CALLOUT_STYLES[block.tone] ?? CALLOUT_STYLES.info,
                )}
              >
                {block.text}
              </p>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}

/**
 * Renders a course's submodules as ordered, collapsible sections — each with a
 * number, title, summary and its own content blocks. Used when a course (e.g.
 * a management course) is split into submodules instead of one flat body.
 */
export function CourseSubmodules({
  submodules,
  courseId = "",
  passedSubmodules,
  renderQuiz,
}: {
  submodules: CourseSubmodule[];
  /** Owning course id, used to key submodule progress rows. */
  courseId?: string;
  /** Composite progress keys (courseId#submoduleId) already passed. */
  passedSubmodules?: ReadonlySet<string>;
  /** Learner view: renders the interactive quiz inside each submodule. */
  renderQuiz?: (submodule: CourseSubmodule, index: number) => ReactNode;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (submodules.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="pt-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Submodules
      </h3>
      {submodules.map((submodule, index) => {
        const isOpen = open[submodule.id] ?? index === 0;
        const passed = passedSubmodules?.has(submoduleProgressKey(courseId, submodule.id));
        return (
          <Collapsible
            key={submodule.id || index}
            open={isOpen}
            onOpenChange={(next) =>
              setOpen((current) => ({ ...current, [submodule.id || String(index)]: next }))
            }
            className="rounded-lg border border-border bg-muted/20"
          >
            <CollapsibleTrigger className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[10px] font-bold text-primary">
                {index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">
                  {submodule.title || `Submodule ${index + 1}`}
                </span>
                {submodule.summary ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {submodule.summary}
                  </span>
                ) : null}
              </span>
              {submodule.quiz.length > 0 ? (
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  {passed ? "Passed · " : ""}{submodule.quiz.length} question{submodule.quiz.length === 1 ? "" : "s"}
                </span>
              ) : null}
              <ChevronDown
                className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")}
                aria-hidden="true"
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="border-t border-border px-3 py-3">
              <div className="flex flex-col gap-3">
                <CourseBlocks blocks={submodule.blocks} />
                {renderQuiz ? renderQuiz(submodule, index) : null}
              </div>
            </CollapsibleContent>
          </Collapsible>
        );
      })}
    </div>
  );
}

export function CourseHeroVideo({
  url,
  title,
}: {
  url: string | null | undefined;
  title?: string;
}) {
  if (!url || !url.trim()) return null;
  return <VideoEmbed url={url} title={title} />;
}

export function CourseResources({
  resources,
  courseId,
}: {
  resources: CourseResource[];
  /** When set, each resource opens as a full reader page instead of inline. */
  courseId?: string;
}) {
  if (resources.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Link2 className="size-3" aria-hidden="true" /> Resources
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {resources.map((resource, index) => {
          const label = resource.label || resource.url;
          const readerHref = courseId
            ? `/academy/resource/${encodeURIComponent(courseId)}/${index}`
            : null;
          const body = (
            <>
              {resource.imageUrl ? (
                <span className="block aspect-[16/9] w-full overflow-hidden rounded-md border border-border bg-muted">
                  <img
                    src={resource.imageUrl}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                  />
                </span>
              ) : null}
              <span className="flex items-center gap-1.5 text-sm font-medium text-primary">
                {readerHref ? (
                  <BookOpen className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 truncate">{label}</span>
              </span>
              {resource.description ? (
                <span className="line-clamp-2 text-xs text-muted-foreground">
                  {resource.description}
                </span>
              ) : null}
              {readerHref ? (
                <span className="text-xs font-medium text-primary/80">Read full page →</span>
              ) : null}
            </>
          );
          const cardClass =
            "flex flex-col gap-1.5 rounded-lg border border-border bg-card p-2.5 text-left transition-colors hover:border-primary/50 hover:bg-accent";
          return readerHref ? (
            <a key={index} href={readerHref} className={cardClass}>
              {body}
            </a>
          ) : (
            <a
              key={index}
              href={resource.url}
              target="_blank"
              rel="noopener noreferrer"
              className={cardClass}
            >
              {body}
            </a>
          );
        })}
      </div>
    </div>
  );
}



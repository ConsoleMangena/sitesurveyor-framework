import { WHITE_PAPER_URL } from "@/config/links";
import { cn } from "@/lib/utils";

const REPOSITORY_URL = "https://github.com/ConsoleMangena/sitesurveyor-framework";

/**
 * The shell's footer, after the Mantis template's: a caption on the left and
 * the outbound links on the right, pushed to the bottom of the content column
 * by `mt-auto` rather than pinned to the viewport.
 *
 * It scrolls with the page on purpose — a pinned footer would eat height from
 * the tables this app is mostly made of.
 */
export function Footer({ className }: { className?: string }) {
  const linkClass =
    "text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline";

  return (
    <footer
      className={cn(
        "mt-auto flex flex-col items-center justify-between gap-2 px-4 pt-6 sm:flex-row",
        className,
      )}
    >
      <p className="text-xs text-muted-foreground">
        © {new Date().getFullYear()} SiteSurveyor · Eineva Incorporated
      </p>
      <div className="flex items-center gap-4">
        <a
          href={WHITE_PAPER_URL}
          target="_blank"
          rel="noreferrer"
          className={linkClass}
        >
          White paper
        </a>
        <a
          href={REPOSITORY_URL}
          target="_blank"
          rel="noreferrer"
          className={linkClass}
        >
          Source
        </a>
      </div>
    </footer>
  );
}

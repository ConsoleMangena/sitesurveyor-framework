import LinearLoader from "./LinearLoader.tsx";
import { cn } from "@/lib/utils";

interface PageLoaderProps {
  className?: string;
  compact?: boolean;
  label?: string;
}

/**
 * A page-region wait, which in the template is the same 6px bar the app uses
 * at the top of the window rather than a centred spinner.
 *
 * The box keeps its height so a region that is loading does not collapse and
 * then shove the page around when the content arrives — the bar is pinned to
 * the top of that reserved box.
 */
export default function PageLoader({
  className,
  compact = false,
  label,
}: PageLoaderProps) {
  return (
    <div
      className={cn(
        "flex w-full items-start justify-center overflow-hidden",
        compact ? "min-h-30 p-5" : "min-h-60 p-8",
        className,
      )}
    >
      <LinearLoader label={label ?? "Loading"} className="max-w-md" />
    </div>
  );
}

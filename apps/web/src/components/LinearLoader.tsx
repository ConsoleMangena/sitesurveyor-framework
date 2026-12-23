import { cn } from "@/lib/utils";

interface LinearLoaderProps {
  /**
   * Pin across the top of the viewport, which is what the template's `Loader`
   * does — it is the indicator the Mantis dashboard shows while its own data
   * resolves. Omitted, the bar fills its parent instead.
   */
  fixed?: boolean;
  /** Announced to assistive tech. Defaults to "Loading". */
  label?: string;
  className?: string;
}

/**
 * The Mantis loader, ported from `components/Loader.jsx` and its
 * `themes/overrides/LinearProgress.js`.
 *
 * The template wraps MUI's `<LinearProgress color="primary">` in a
 * `position: fixed; top: 0; left: 0; width: 100%; z-index: 2001` box, and the
 * override gives the track and the bar `height: 6` with `borderRadius: 100` —
 * so it is a 6px, fully rounded, primary-coloured bar sliding across the very
 * top of the page. That is the whole loading vocabulary of the template: there
 * is no spinner anywhere in it.
 *
 * It replaces the app's spinning ring everywhere a page or the session is
 * waiting, which is why the ring component is gone rather than left beside it.
 */
export default function LinearLoader({
  fixed = false,
  label = "Loading",
  className,
}: LinearLoaderProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      data-slot="linear-loader"
      className={cn("mantis-progress", fixed && "mantis-progress--fixed", className)}
    >
      <span className="mantis-progress-bar" aria-hidden="true" />
    </div>
  );
}

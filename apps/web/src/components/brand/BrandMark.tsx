import { cn } from "@/lib/utils.ts";

/**
 * The official SiteSurveyor logo lockup (`public/logo.svg`) — a confirmed brand
 * asset that is never redrawn, recoloured or cropped — mounted on the sheet of
 * white it was drawn for. The artwork's own whites are cut-outs against that
 * white and specks against anything else, so the sheet travels with it; see
 * `styles/brand.css` for why it is a sheet and not a filter.
 *
 * `className` sets the sheet's box, so a caller passes one size (`size-9`) and
 * the artwork insets itself proportionally.
 */
export function BrandMark({
  className,
  label,
}: {
  className?: string;
  /** Name the mark for assistive tech where it is the only brand on screen. */
  label?: string;
}) {
  return (
    <span
      {...(label
        ? { role: "img", "aria-label": label }
        : { "aria-hidden": true as const })}
      className={cn("brand-sheet shrink-0 select-none", className)}
    >
      <img src="/logo.svg" alt="" />
    </span>
  );
}

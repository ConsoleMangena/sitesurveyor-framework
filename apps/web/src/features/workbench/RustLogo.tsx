import { cn } from "@/lib/utils.ts";

/**
 * The Sandbox's mark: the Earth Observation engine's own logo,
 * `public/rustengine.png` — a Rust gear on the accent the engine ships with.
 *
 * `public/rustengine-icon.png` is that artwork at 192px for use at glyph size.
 * The master is 1024² and 1.6 MB, and this mark renders in the sidebar rail of
 * every workspace page, in the Sandbox title bar and in the script editor's
 * status bar — paying for the master on each of those is not a trade worth
 * making. 192px covers the largest placement (40px) at 4×. If the master is
 * replaced, regenerate the icon in the same commit:
 *
 *   python -c "from PIL import Image; Image.open('public/rustengine.png') \
 *     .convert('RGBA').resize((192, 192), Image.LANCZOS) \
 *     .save('public/rustengine-icon.png', optimize=True)"
 *
 * One component, because the sidebar, the Sandbox header, the empty state and
 * the editor's status bar all brand the same thing: two copies drift into two
 * logos.
 */
export default function RustLogo({
  className,
  label = "Rust",
}: {
  className?: string;
  /** The accessible name. Pass an empty string where a visible label already
   *  says "Sandbox", so the mark stays decorative. */
  label?: string;
}) {
  const decorative = label.length === 0;

  return (
    <img
      src="/rustengine-icon.png"
      alt={label}
      width={192}
      height={192}
      className={cn("shrink-0 select-none object-contain", className)}
      /* A decorative mark must not announce itself twice: the nav row and the
         tab already read "Sandbox" out loud. */
      aria-hidden={decorative || undefined}
    />
  );
}

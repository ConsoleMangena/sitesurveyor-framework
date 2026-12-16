/**
 * The Sandbox's mark: the Rust gear, for the language its engine is written in.
 *
 * lucide has no Rust icon, so the mark is an inline SVG — a cog with the letter
 * in it, drawn with `currentColor` so a caller tints it like any other icon and
 * a ring cut out in the page's own background so the teeth read as teeth rather
 * than as a disc. The gear belongs to the Rust Foundation as its language mark;
 * it is used here for exactly what that mark denotes — this is Rust — and not
 * as a product logo.
 *
 * One component, because the editor's status bar and the Sandbox header both
 * brand the same thing: two copies of an SVG drift into two logos.
 */
export default function RustLogo({
  className,
  label = "Rust",
}: {
  className?: string;
  /** The accessible name, for callers whose context already says "Rust". */
  label?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      role="img"
      aria-label={label}
      fill="currentColor"
    >
      <circle cx="12" cy="12" r="7.2" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((angle) => (
        <rect
          key={angle}
          x="11"
          y="0.8"
          width="2"
          height="3.8"
          rx="0.7"
          transform={`rotate(${angle} 12 12)`}
        />
      ))}
      <circle cx="12" cy="12" r="4.7" fill="var(--background)" />
      <path d="M9.5 8.5h2.7a1.95 1.95 0 0 1 .95 3.65l1.95 2.35h-2l-1.75-2.15h-.75v2.15h-1.1V8.5zm1.1 1v1.8h1.5a.9.9 0 0 0 0-1.8h-1.5z" />
    </svg>
  );
}

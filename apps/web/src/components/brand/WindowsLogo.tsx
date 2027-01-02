/**
 * The Microsoft Windows mark — the four panes — used to label the Windows
 * download and nothing else.
 *
 * Drawn once here so the sign-in row and any future call site cannot drift into
 * two different Windows marks. `fill` is Microsoft's own blue (#0078D4) rather
 * than `currentColor`: the point of the mark is that the row says which
 * platform the file installs on before the label is read, and a pane tinted to
 * the link colour reads as a generic glyph.
 *
 * The panes are decorative. The label beside them already says "Download for
 * Windows", so announcing the artwork would repeat it to a screen reader.
 *
 * Trademark: the Windows logo is Microsoft's. It is used here in its
 * referential sense — to say that this file is the Windows build — which is
 * what the mark is for; it is not a SiteSurveyor asset and must not be
 * recomposed, recoloured or used as this project's own branding.
 */
export function WindowsLogo({
  size = 14,
  className,
}: {
  /** Side of the square the mark occupies, in px. */
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 88 88"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={{ flexShrink: 0 }}
    >
      {/* Four equal panes in a 2×2 grid: 40px each, separated by an 8px gutter. */}
      <path
        fill="#0078D4"
        d="M0 0h40v40H0zM48 0h40v40H48zM0 48h40v40H0zM48 48h40v40H48z"
      />
    </svg>
  );
}

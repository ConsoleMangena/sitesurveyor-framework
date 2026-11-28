/**
 * AuthBackground
 *
 * The drafting board behind the auth sheet. Decorative only, fixed to the
 * viewport, and animated through `transform` alone so low-end devices never
 * relayout while the backdrop breathes.
 */
export default function AuthBackground() {
  return (
    <div className="auth-background" aria-hidden="true">
      <div className="auth-bg-grid" />
      <div className="auth-bg-scale" />
      <span className="auth-bg-tick auth-bg-tick--tl" />
      <span className="auth-bg-tick auth-bg-tick--tr" />
      <span className="auth-bg-tick auth-bg-tick--bl" />
      <span className="auth-bg-tick auth-bg-tick--br" />
      <div className="auth-bg-vignette" />
    </div>
  );
}

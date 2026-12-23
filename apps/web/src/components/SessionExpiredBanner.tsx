import { Clock } from "lucide-react";
import { useAuthStore } from "../lib/auth/auth-store";
import ErrorNotice from "./errors/ErrorNotice";

/**
 * Why the reader is looking at a sign-in form: the token they had went stale.
 *
 * One line, no explanation and no second call to action. The card it sits in
 * is a sign-in form, so "sign in again" is the sentence the form itself makes;
 * a button repeating it, a paragraph explaining that nothing was lost, and a
 * link to the page the reader is already on were three ways of saying the same
 * thing over a 400px column, and they pushed the form off a laptop screen.
 *
 * It sits at the very top of the card, above the heading, so it is the first
 * thing read and the last thing clipped: `.auth-col` settles itself with auto
 * margins, which collapse to zero on a page taller than the stage, so the top
 * of the card scrolls into view rather than above it.
 *
 * `role="status"` rather than `alert`: nothing is lost and the reader is not
 * mid-submit, so the notice waits its turn instead of interrupting a screen
 * reader mid-sentence. Focus is never taken. The dismiss control is an icon
 * with an accessible name — the only word on it that is not on the glass.
 */
export default function SessionExpiredBanner() {
  const sessionExpired = useAuthStore((s) => s.sessionExpired);
  const dismiss = useAuthStore((s) => s.dismissSessionExpired);

  if (!sessionExpired) return null;

  return (
    <ErrorNotice
      tone="warning"
      layout="panel"
      role="status"
      icon={<Clock size={16} />}
      title="Session Expired"
      onDismiss={dismiss}
    />
  );
}

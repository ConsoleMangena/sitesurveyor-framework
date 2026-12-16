import { Clock } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuthStore } from "../lib/auth/auth-store";
import ErrorNotice from "./errors/ErrorNotice";
import { Button } from "./ui/button";

/**
 * Session-expiry notice, drawn where a notice belongs: in the workspace's own
 * notice row, under the header, where it pushes the page down.
 *
 * It used to be a fixed pill centred in the viewport (`inset-0` plus
 * `items-center`), which floated over whatever the reader was working on and
 * hid the middle of the page — including the form they might have been typing
 * into when the token went stale.
 *
 * `role="status"` rather than `alert`: nothing is lost and the reader is not
 * mid-submit, so the notice waits its turn instead of interrupting a screen
 * reader mid-sentence. Focus is never taken; the sign-in link is reachable by
 * tab in document order.
 *
 * Rendered in two places, both in flow: the workspace chrome row under the
 * header, and the top of the auth column, because a stale token is the
 * commonest reason a reader lands on the sign-in page and the page should
 * say so.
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
      title="Session expired"
      onDismiss={dismiss}
      action={
        <Button asChild size="sm" variant="outline">
          <Link to="/login">Sign in again</Link>
        </Button>
      }
    >
      The workspace stopped accepting this session. Nothing you saved has been
      lost — sign in again to carry on.
    </ErrorNotice>
  );
}

import { AlertTriangle } from "lucide-react";
import { useAuthStore } from "../../lib/auth/auth-store";
import ErrorNotice from "../errors/ErrorNotice";

/**
 * The reason the app could not open a workspace, shown where the reader lands.
 *
 * The store has carried an `error` for as long as `syncUser` has had failure
 * branches, but nothing rendered it: a reader whose profile did not map to a
 * workspace was redirected to the sign-in page with no explanation, which
 * looks exactly like being signed out for no reason. This puts the message
 * above the form on every auth surface, next to the session-expiry notice and
 * in the same in-flow position, so the two never cover the page.
 *
 * `role="alert"` here, unlike the expiry notice: this one explains a failure
 * the reader just hit, and there is no form in front of it to interrupt.
 *
 * Rendered by `AuthShell`, which every auth page uses. Dismissing clears the
 * store so the notice does not follow the reader from page to page.
 */
export default function AuthStoreNotice() {
  const error = useAuthStore((s) => s.error);
  const setError = useAuthStore((s) => s.setError);

  if (!error) return null;

  return (
    <ErrorNotice
      tone="danger"
      layout="panel"
      role="alert"
      icon={<AlertTriangle size={16} />}
      title="We could not open your workspace"
      onDismiss={() => setError(null)}
    >
      {error}
    </ErrorNotice>
  );
}

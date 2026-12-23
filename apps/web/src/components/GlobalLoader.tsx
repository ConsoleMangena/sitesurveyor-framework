import LinearLoader from "./LinearLoader.tsx";
import { useAuthStore } from "../lib/auth/auth-store";

/**
 * The session transition indicator: the template's loader, pinned across the
 * top of the window, exactly where Mantis puts it while its dashboard
 * resolves.
 *
 * It used to be a full-screen blurred overlay with a spinner, which blocked
 * input during sign-in and sign-out. The bar reports the same wait without
 * taking the page away — and the surfaces that actually need to refuse input
 * already disable their own controls while their request is in flight.
 */
export default function GlobalLoader() {
  const isAuthLoading = useAuthStore((s) => s.isAuthLoading);

  if (!isAuthLoading) return null;

  return <LinearLoader fixed label="Signing in" />;
}

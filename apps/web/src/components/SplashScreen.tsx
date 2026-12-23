import { useEffect, useState } from "react";
import LinearLoader from "./LinearLoader.tsx";
import { cn } from "@/lib/utils";

interface SplashScreenProps {
  onFinish?: () => void;
  duration?: number;
  /** Keep the splash visible indefinitely (e.g. while auth is still resolving). */
  hold?: boolean;
}

/**
 * The full-bleed startup screen.
 *
 * It is an overlay: App.tsx renders the router tree first and draws this on
 * top while the session and workspace resolve, so the document is never a
 * blank splash on its own. It stays `fixed inset-0` and opaque for that
 * reason — it has to hide the sign-in route underneath, which a returning
 * signed-in user would otherwise see for the length of the session check.
 *
 * The waiting indicator is the template's linear bar under the brand lockup,
 * not a spinner: the template has no spinner, and the bar reads as one system
 * with the top-of-window wait that follows it.
 */
export default function SplashScreen({
  onFinish,
  duration = 3000,
  hold = false,
}: SplashScreenProps) {
  const [fadeOut, setFadeOut] = useState(false);

  useEffect(() => {
    if (hold || !onFinish) return;
    const timer = setTimeout(() => {
      setFadeOut(true);
      setTimeout(onFinish, 600);
    }, duration);

    return () => clearTimeout(timer);
  }, [duration, hold, onFinish]);

  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn(
        "fixed inset-0 z-9999 flex flex-col items-center justify-center gap-8 bg-background px-5 py-4 transition-opacity duration-500 ease-out",
        fadeOut && "pointer-events-none opacity-0",
      )}
    >
      <img
        src="/logo.svg"
        alt=""
        aria-hidden="true"
        className="w-40 max-w-[60vw]"
        width={200}
        height={138}
        decoding="async"
      />
      <LinearLoader className="max-w-64" />
    </div>
  );
}
